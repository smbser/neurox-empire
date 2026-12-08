'use strict';
const {Pool}=require('pg');
const game=require('./game');
const schema='neurox_private';
function poolConfig(){
  const u=new URL(process.env.DATABASE_URL);
  if(!['postgres:','postgresql:'].includes(u.protocol))throw new Error('Invalid DATABASE_URL protocol');
  const password=process.env.SUPABASE_DB_PASSWORD||decodeURIComponent(u.password);
  if(!password||password.includes('[YOUR-PASSWORD]')||password.includes('[YOUR_DATABASE_PASSWORD]'))throw new Error('Database password missing');
  return {host:u.hostname,port:Number(u.port||5432),user:decodeURIComponent(u.username),password,
    database:decodeURIComponent(u.pathname.slice(1))||'postgres',
    ssl:{rejectUnauthorized:true,ca:require("node:fs").readFileSync(require("node:path").join(__dirname,"supabase-ca.crt")),...(process.env.SUPABASE_CA_CERT?{ca:process.env.SUPABASE_CA_CERT.replace(/\\n/g,'\n')}: {})},
    max:5,connectionTimeoutMillis:10000,idleTimeoutMillis:30000};
}
async function createCloudStore(){
  const pool=new Pool(poolConfig());
  pool.on('error',e=>console.error('Database connection error',e.code||e.name));
  try{
    await pool.query(`CREATE SCHEMA IF NOT EXISTS neurox_private;
      REVOKE ALL ON SCHEMA neurox_private FROM PUBLIC;
      CREATE TABLE IF NOT EXISTS neurox_private.game_progress(
        player_key TEXT PRIMARY KEY,state_json JSONB NOT NULL,revision BIGINT NOT NULL,updated_at BIGINT NOT NULL);
      CREATE TABLE IF NOT EXISTS neurox_private.game_batches(
        player_key TEXT NOT NULL,batch_id TEXT NOT NULL,created_at BIGINT NOT NULL,PRIMARY KEY(player_key,batch_id));
      CREATE INDEX IF NOT EXISTS game_batches_time ON neurox_private.game_batches(created_at);
      CREATE TABLE IF NOT EXISTS neurox_private.game_rate(
        player_key TEXT PRIMARY KEY,tokens DOUBLE PRECISION NOT NULL,updated_at BIGINT NOT NULL);
      REVOKE ALL ON ALL TABLES IN SCHEMA neurox_private FROM PUBLIC;
      ALTER TABLE neurox_private.game_progress ENABLE ROW LEVEL SECURITY;
      ALTER TABLE neurox_private.game_batches ENABLE ROW LEVEL SECURITY;
      ALTER TABLE neurox_private.game_rate ENABLE ROW LEVEL SECURITY;`);
  }catch(e){await pool.end();throw e}
  async function tx(fn){
    const conn=await pool.connect();
    try{
      await conn.query('BEGIN');
      const data=await fn(conn);
      await conn.query('COMMIT');
      return data;
    }catch(e){try{await conn.query('ROLLBACK')}catch{}throw e}
    finally{conn.release()}
  }
  async function load(conn,id){
    const start=Date.now();
    await conn.query(`INSERT INTO ${schema}.game_progress(player_key,state_json,revision,updated_at)
      VALUES($1,$2,0,$3) ON CONFLICT(player_key) DO NOTHING`,[id,JSON.stringify(game.defaults(start)),start]);
    const {rows:[row]}=await conn.query(`SELECT state_json,revision FROM ${schema}.game_progress WHERE player_key=$1 FOR UPDATE`,[id]);
    const now=Date.now(),state=row.state_json;
    return {state,revision:Number(row.revision)+1,offline:game.accrue(state,now),serverTime:now};
  }
  async function persist(conn,id,data){
    await conn.query(`UPDATE ${schema}.game_progress SET state_json=$2,revision=$3,updated_at=$4 WHERE player_key=$1`,
      [id,JSON.stringify(data.state),data.revision,data.serverTime]);
    return data;
  }
  function readProgress(id){return tx(async conn=>persist(conn,id,await load(conn,id)))}
  let lastPrune=0;
  function actionProgress(id,batchId,actions){
    return tx(async conn=>{
      const data=await load(conn,id),now=data.serverTime;
      const seen=await conn.query(`SELECT 1 FROM ${schema}.game_batches WHERE player_key=$1 AND batch_id=$2`,[id,batchId]);
      if(seen.rowCount)return {...await persist(conn,id,data),duplicate:true,accepted:0};
      const {rows:[prior]}=await conn.query(`SELECT tokens,updated_at FROM ${schema}.game_rate WHERE player_key=$1`,[id]);
      const rate={tokens:prior?Math.min(15,prior.tokens+Math.max(0,now-Number(prior.updated_at))*0.01):15};
      let accepted=0;
      for(const action of actions)if(game.apply(data.state,action,now,rate))accepted++;
      await conn.query(`INSERT INTO ${schema}.game_rate(player_key,tokens,updated_at) VALUES($1,$2,$3)
        ON CONFLICT(player_key) DO UPDATE SET tokens=excluded.tokens,updated_at=excluded.updated_at`,[id,rate.tokens,now]);
      await conn.query(`INSERT INTO ${schema}.game_batches(player_key,batch_id,created_at) VALUES($1,$2,$3)`,[id,batchId,now]);
      if(now-lastPrune>3600000){await conn.query(`DELETE FROM ${schema}.game_batches WHERE created_at<$1`,[now-172800000]);lastPrune=now}
      return {...await persist(conn,id,data),accepted};
    });
  }
  async function importSQLite(rows,rates,batches){
    return tx(async conn=>{
      let imported=0,skipped=0;
      for(const row of rows){
        const insertion=await conn.query(`INSERT INTO ${schema}.game_progress(player_key,state_json,revision,updated_at)
          VALUES($1,$2,$3,$4) ON CONFLICT(player_key) DO NOTHING`,[row.player_key,row.state_json,row.revision,row.updated_at]);
        if(insertion.rowCount){
          imported++;
          for(const r of rates.filter(r=>r.player_key===row.player_key))
            await conn.query(`INSERT INTO ${schema}.game_rate(player_key,tokens,updated_at) VALUES($1,$2,$3) ON CONFLICT DO NOTHING`,[r.player_key,r.tokens,r.updated_at]);
          for(const b of batches.filter(b=>b.player_key===row.player_key))
            await conn.query(`INSERT INTO ${schema}.game_batches(player_key,batch_id,created_at) VALUES($1,$2,$3) ON CONFLICT DO NOTHING`,[b.player_key,b.batch_id,b.created_at]);
        }else skipped++;
      }
      return {imported,skipped};
    });
  }
  return {readProgress,actionProgress,importSQLite,health:()=>pool.query('SELECT 1'),close:()=>pool.end(),type:'postgres'};
}
module.exports={createCloudStore,poolConfig};
