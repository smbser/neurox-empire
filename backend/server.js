'use strict';
const express=require('express');
const crypto=require('node:crypto');
const path=require('node:path');
require('dotenv').config({path:path.join(__dirname,'.env'),quiet:true});
const app=express();
const root=path.resolve(__dirname,'..');
let store;
app.disable('x-powered-by');
app.use(express.json({limit:'16kb'}));
app.get('/health',async(req,res)=>{await store.health();res.json({status:'ok',database:store.type})});
// Only explicitly listed public files. Never expose the database or environment file.
app.get('/',(req,res)=>res.sendFile(path.join(root,'index.html')));
app.get('/index.html',(req,res)=>res.sendFile(path.join(root,'index.html')));
app.get(/^\/Rob(?:%20| )([1-5])\.PNG$/,(req,res)=>res.sendFile(path.join(root,'Rob '+req.params[0]+'.PNG')));
function player(req){
  const raw=req.get('X-NeuroX-Auth');
  if(raw){
    const token=process.env.TELEGRAM_BOT_TOKEN||process.env.BOT_TOKEN;
    if(!token)return null;
    const params=new URLSearchParams(raw);
    const hash=params.get('hash');params.delete('hash');
    if(!hash||!/^[a-f0-9]{64}$/i.test(hash))return null;
    const check=[...params.entries()].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,v])=>k+'='+v).join('\n');
    const key=crypto.createHmac('sha256','WebAppData').update(token).digest();
    const expected=crypto.createHmac('sha256',key).update(check).digest();
    if(!crypto.timingSafeEqual(expected,Buffer.from(hash,'hex')))return null;
    const age=Date.now()/1000-Number(params.get('auth_date'));
    if(!Number.isFinite(age)||age< -60||age>86400)return null;
    try{const user=JSON.parse(params.get('user'));return Number.isSafeInteger(user.id)&&user.id>0?'tg:'+user.id:null}catch(e){return null}
  }
  const guest=req.get('X-NeuroX-Guest')||'';
  return /^[a-f0-9]{64}$/.test(guest)?'guest:'+crypto.createHash('sha256').update(guest).digest('hex'):null;
}
function identify(req,res,next){
  res.set('Cache-Control','no-store');
  req.player=player(req);
  if(!req.player)return res.status(401).json({error:'Unauthorized'});
  next();
}
app.get('/api/progress',identify,async(req,res)=>res.json(await store.readProgress(req.player)));
app.put('/api/progress',identify,(req,res)=>res.status(405).json({error:'Balance is calculated by the server'}));
app.post('/api/action',identify,async(req,res)=>{
  const {batchId,actions}=req.body||{};
  if(typeof batchId!=='string'||!/^[a-f0-9]{32}$/.test(batchId)||!Array.isArray(actions)||actions.length<1||actions.length>25||
    !actions.every(a=>a&&typeof a==='object'&&['tap','upgrade','buy','daily','mission','chest','turbo'].includes(a.type)&&
      (a.type!=='buy'||(Number.isInteger(a.i)&&a.i>=0&&a.i<4))))
    return res.status(400).json({error:'Invalid actions'});
  res.json(await store.actionProgress(req.player,batchId,actions));
});
// NEUROX_CLOUD_DEPLOY_V3 (NEUROX_AUTHORITATIVE_V2 retained)
app.use((err,req,res,next)=>{
  console.error('API error',err.code||err.name);
  if(res.headersSent)return next(err);
  res.status(err.status===400?400:503).json({error:'Request failed'});
});
async function start(){
  const cloudRequired=process.env.RENDER==='true'||process.env.NODE_ENV==='production';
  if(cloudRequired&&!process.env.DATABASE_URL)throw new Error('DATABASE_URL required');
  if(process.env.DATABASE_URL&&!(process.env.NEUROX_TEST_SQLITE==='1'&&!cloudRequired)){
    store=await require('./cloud-store').createCloudStore();
  }else{
    store=require('./sqlite-store').createSQLiteStore();
  }
  const port=Number(process.env.PORT||3000);
  app.listen(port,'0.0.0.0',()=>console.log('NEUROX SERVER ONLINE '+port+' ('+store.type+')'));
}
start().catch(err=>{console.error('Server startup failed:',err.code||err.name);process.exitCode=1});
