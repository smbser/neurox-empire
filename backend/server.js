'use strict';
const express=require('express');
const Database=require('better-sqlite3');
const crypto=require('node:crypto');
const path=require('node:path');
const fs=require('node:fs');
require('dotenv').config({path:path.join(__dirname,'.env'),quiet:true});
const app=express();
const root=path.resolve(__dirname,'..');
const dbPath=process.env.NEUROX_DB_PATH||(
  fs.existsSync(path.join(__dirname,'neurox.db'))?path.join(__dirname,'neurox.db'):
  fs.existsSync(path.join(root,'neurox.db'))?path.join(root,'neurox.db'):path.join(__dirname,'neurox.db'));
const db=new Database(dbPath);
db.pragma('journal_mode = WAL');
db.exec(`
  CREATE TABLE IF NOT EXISTS players (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    telegram_id TEXT UNIQUE NOT NULL,
    username TEXT,
    balance INTEGER DEFAULT 0,
    energy INTEGER DEFAULT 1000,
    level INTEGER DEFAULT 1,
    total_taps INTEGER DEFAULT 0
  )
`);
db.exec(`CREATE TABLE IF NOT EXISTS game_progress (
  player_key TEXT PRIMARY KEY,
  state_json TEXT NOT NULL,
  revision INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
)`);
app.disable('x-powered-by');
app.use(express.json({limit:'16kb'}));
app.get('/health',(req,res)=>res.json({status:'ok'}));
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
function clean(v){
  if(!v||typeof v!=='object')return null;
  const n=(x,max,integer=false)=>typeof x==='number'&&Number.isFinite(x)&&x>=0&&x<=max&&(!integer||Number.isInteger(x));
  if(!n(v.coins,1e100)||!n(v.level,100,true)||v.level<1||!n(v.energy,1000)||!n(v.taps,1e12,true)||!n(v.last,Date.now()+60000)||!n(v.streak,1e9,true)||!n(v.turboUntil,Date.now()+120000))return null;
  if(!Array.isArray(v.owned)||v.owned.length!==4||!v.owned.every(x=>n(x,100,true)))return null;
  const dates=['daily','mission','day','chest','turboDay'];
  if(!dates.every(k=>typeof v[k]==='string'&&/^(?:\d{4}-\d{2}-\d{2})?$/.test(v[k])))return null;
  const out={};for(const k of ['coins','level','energy','taps','last','streak','turboUntil','owned',...dates])out[k]=v[k];
  return out;
}
const get=db.prepare('SELECT state_json,revision FROM game_progress WHERE player_key=?');
const put=db.prepare('INSERT INTO game_progress(player_key,state_json,revision,updated_at) VALUES(?,?,?,?) ON CONFLICT(player_key) DO UPDATE SET state_json=excluded.state_json,revision=excluded.revision,updated_at=excluded.updated_at');
app.get('/api/progress',identify,(req,res)=>{
  const row=get.get(req.player);
  res.json(row?{state:JSON.parse(row.state_json),revision:row.revision}:{state:null,revision:0});
});
const update=db.transaction((id,state,rev)=>{
  const old=get.get(id);
  if((old?.revision||0)!==rev)return null;
  const next=rev+1;
  put.run(id,JSON.stringify(state),next,Date.now());
  return next;
});
app.put('/api/progress',identify,(req,res)=>{
  const state=clean(req.body?.state),rev=req.body?.revision;
  if(!state||!Number.isSafeInteger(rev)||rev<0)return res.status(400).json({error:'Invalid progress'});
  const next=update(req.player,state,rev);
  if(next===null)return res.status(409).json({error:'Version conflict'});
  res.json({revision:next});
});
const port=Number(process.env.PORT||3000);
app.listen(port,'0.0.0.0',()=>console.log('NEUROX SERVER ONLINE '+port));
