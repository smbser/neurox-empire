'use strict';
const path=require('node:path');
const fs=require('node:fs');
const Database=require('better-sqlite3');
function createSQLiteStore(){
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
// NEUROX_AUTHORITATIVE_V2
const game=require('./game');
const get=db.prepare('SELECT state_json,revision FROM game_progress WHERE player_key=?');
const put=db.prepare('INSERT INTO game_progress(player_key,state_json,revision,updated_at) VALUES(?,?,?,?) ON CONFLICT(player_key) DO UPDATE SET state_json=excluded.state_json,revision=excluded.revision,updated_at=excluded.updated_at');
db.exec(`CREATE TABLE IF NOT EXISTS game_batches (
 player_key TEXT NOT NULL, batch_id TEXT NOT NULL, created_at INTEGER NOT NULL,
 PRIMARY KEY(player_key,batch_id)
);
CREATE INDEX IF NOT EXISTS game_batches_time ON game_batches(created_at);
CREATE TABLE IF NOT EXISTS game_rate (
 player_key TEXT PRIMARY KEY, tokens REAL NOT NULL, updated_at INTEGER NOT NULL
);`);
const seen=db.prepare('SELECT 1 FROM game_batches WHERE player_key=? AND batch_id=?');
const remember=db.prepare('INSERT INTO game_batches(player_key,batch_id,created_at) VALUES(?,?,?)');
const prune=db.prepare('DELETE FROM game_batches WHERE created_at<?');
const getRate=db.prepare('SELECT tokens,updated_at FROM game_rate WHERE player_key=?');
const putRate=db.prepare('INSERT INTO game_rate(player_key,tokens,updated_at) VALUES(?,?,?) ON CONFLICT(player_key) DO UPDATE SET tokens=excluded.tokens,updated_at=excluded.updated_at');
let lastPrune=0;
function load(id,now){
  const old=get.get(id);
  const state=old?JSON.parse(old.state_json):game.defaults(now);
  const offline=game.accrue(state,now);
  return {state,revision:(old?.revision||0)+1,offline};
}
function persist(id,data,now){
  put.run(id,JSON.stringify(data.state),data.revision,now);
  return {...data,serverTime:now};
}
const readProgress=db.transaction(id=>{
  const now=Date.now();
  return persist(id,load(id,now),now);
});
const actionProgress=db.transaction((id,batchId,actions)=>{
  const now=Date.now();
  const data=load(id,now);
  if(seen.get(id,batchId))return {...persist(id,data,now),duplicate:true,accepted:0};
  const prior=getRate.get(id);
  const rate={tokens:prior?Math.min(15,prior.tokens+Math.max(0,now-prior.updated_at)*0.01):15};
  let accepted=0;
  for(const action of actions)if(game.apply(data.state,action,now,rate))accepted++;
  putRate.run(id,rate.tokens,now);
  remember.run(id,batchId,now);
  if(now-lastPrune>3600000){prune.run(now-172800000);lastPrune=now}
  return {...persist(id,data,now),accepted};
});

return {type:'sqlite',readProgress,actionProgress,health:()=>db.prepare('SELECT 1').get(),close:()=>db.close()};
}
module.exports={createSQLiteStore};
