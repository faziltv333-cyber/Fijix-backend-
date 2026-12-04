
require("dotenv").config();

const express=require("express");
const helmet=require("helmet");
const multer=require("multer");
const path=require("path");
const fs=require("fs");
const crypto=require("crypto");

const app=express();
const PORT=process.env.PORT||3000;
const API_KEY=process.env.KLING_API_KEY;
const PUBLIC_URL=(process.env.PUBLIC_BASE_URL||"").replace(/\/+$/,"");
const KLING="https://api-singapore.klingai.com";

const uploadDir=path.join(__dirname,"uploads");
fs.mkdirSync(uploadDir,{recursive:true});

app.disable("x-powered-by");
app.use(helmet({contentSecurityPolicy:false}));
app.use(express.json({limit:"1mb"}));
app.use((req, res, next) => {
  res.header("Access-Control-Allow-Origin", "*");
  res.header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
  res.header("Access-Control-Allow-Headers", "Origin, X-Requested-With, Content-Type, Accept, Authorization");
  if (req.method === "OPTIONS") {
    return res.sendStatus(200);
  }
  next();
});

const storage=multer.diskStorage({
 destination:(_req,_file,cb)=>cb(null,uploadDir),
 filename:(_req,file,cb)=>{
  const ext=path.extname(file.originalname||"").toLowerCase();
  cb(null,Date.now()+"-"+crypto.randomBytes(8).toString("hex")+ext);
 }
});

const upload=multer({
 storage,
 limits:{fileSize:100*1024*1024,files:2},
 fileFilter:(_req,file,cb)=>{
  const okImage=file.fieldname==="image"&&["image/jpeg","image/png"].includes(file.mimetype);
  const okVideo=file.fieldname==="video"&&["video/mp4","video/quicktime"].includes(file.mimetype);
  if(okImage||okVideo)return cb(null,true);
  cb(new Error("শুধু JPG, PNG, MP4 এবং MOV ফাইল গ্রহণ করা হবে।"));
 }
});

app.use("/uploads",express.static(uploadDir,{index:false,dotfiles:"deny"}));
app.use(express.static(path.join(__dirname,"public")));

function configOK(res){
 if(!API_KEY){
  res.status(503).json({error:"সার্ভারে KLING_API_KEY সেট করা হয়নি।"});
  return false;
 }
 if(!PUBLIC_URL.startsWith("https://")){
  res.status(503).json({error:"PUBLIC_BASE_URL-এ HTTPS ডোমেইন সেট করুন।"});
  return false;
 }
 return true;
}

async function klingRequest(url,options={}){
 const response=await fetch(url,{
  ...options,
  headers:{
   Authorization:"Bearer "+API_KEY,
   "Content-Type":"application/json",
   ...(options.headers||{})
  }
 });

 const data=await response.json().catch(()=>({}));
 if(!response.ok||(typeof data.code==="number"&&data.code!==0)){
  throw new Error(data.message||data.msg||"Kling API request failed: "+response.status);
 }
 return data;
}

app.get("/api/health",(_req,res)=>{
 res.json({ok:true,service:"FIJIX AI VIDEO"});
});

app.post("/api/upload",(req,res)=>{
 upload.fields([
  {name:"image",maxCount:1},
  {name:"video",maxCount:1}
 ])(req,res,err=>{
  if(err)return res.status(400).json({error:err.message});

  const image=req.files?.image?.[0];
  const video=req.files?.video?.[0];

  if(!image||!video){
   return res.status(400).json({error:"ছবি ও ভিডিও দুটিই আপলোড করুন।"});
  }

  if(image.size>50*1024*1024){
   fs.unlink(image.path,()=>{});
   fs.unlink(video.path,()=>{});
   return res.status(400).json({error:"ছবির আকার ৫০ MB-এর বেশি।"});
  }

  if(!configOK(res))return;

  res.json({
   imageUrl:PUBLIC_URL+"/uploads/"+encodeURIComponent(image.filename),
   videoUrl:PUBLIC_URL+"/uploads/"+encodeURIComponent(video.filename)
  });
 });
});

app.post("/api/generate",async(req,res)=>{
 if(!configOK(res))return;

 const {imageUrl,videoUrl,prompt,keepAudio}=req.body||{};
 if(!imageUrl||!videoUrl){
  return res.status(400).json({error:"ছবি ও ভিডিও আগে আপলোড করুন।"});
 }

 const origin=new URL(PUBLIC_URL).origin;

 for(const value of [imageUrl,videoUrl]){
  let parsed;
  try{parsed=new URL(value);}
  catch{return res.status(400).json({error:"ফাইল URL সঠিক নয়।"});}

  if(parsed.origin!==origin||!parsed.pathname.startsWith("/uploads/")){
   return res.status(400).json({error:"শুধু নিজের আপলোড করা ফাইল ব্যবহার করুন।"});
  }
 }

 try{
  const result=await klingRequest(KLING+"/motion-control/kling-3.0",{
   method:"POST",
   body:JSON.stringify({
    contents:[
     {
      type:"prompt",
      text:String(prompt||"Transfer the motion from the reference video to the person in the reference image. Preserve the person's appearance as consistently as possible and create natural movement.").slice(0,2400)
     },
     {type:"image",url:imageUrl},
     {type:"video",url:videoUrl}
    ],
    settings:{
     character_orientation:"video",
     resolution:"1080p",
     audio:keepAudio===false?"off":"original"
    },
    options:{
     watermark_info:{enabled:false}
    }
   })
  });

  const taskId=result?.data?.id;
  if(!taskId){
   return res.status(502).json({error:"Kling থেকে Task ID পাওয়া যায়নি।"});
  }

  res.json({
   taskId,
   status:result.data.status||"submitted"
  });

 }catch(error){
  console.error(error);
  res.status(502).json({error:error.message||"AI কাজ শুরু করা যায়নি।"});
 }
});

app.get("/api/tasks/:taskId",async(req,res)=>{
 if(!configOK(res))return;

 const taskId=String(req.params.taskId||"");
 if(!/^[a-zA-Z0-9_-]{5,100}$/.test(taskId)){
  return res.status(400).json({error:"Task ID সঠিক নয়।"});
 }

 try{
  const result=await klingRequest(
   KLING+"/tasks?task_ids="+encodeURIComponent(taskId),
   {method:"GET"}
  );

  const task=Array.isArray(result?.data)
   ?result.data.find(x=>String(x.id)===taskId)||result.data[0]
   :result?.data;

  if(!task)return res.status(404).json({error:"Task পাওয়া যায়নি।"});

  const output=Array.isArray(task.outputs)
   ?task.outputs.find(x=>x.type==="video"&&x.url)
   :null;

  res.json({
   taskId:task.id,
   status:task.status||"processing",
   message:task.message||"",
   videoUrl:output?.url||null,
   duration:output?.duration||null
  });

 }catch(error){
  console.error(error);
  res.status(502).json({error:error.message||"Task status পাওয়া যায়নি।"});
 }
});

app.use((err,_req,res,_next)=>{
 console.error(err);
 res.status(500).json({error:"সার্ভারে সমস্যা হয়েছে।"});
});

app.listen(PORT,()=>{
 console.log("FIJIX AI VIDEO running on port "+PORT);
});
