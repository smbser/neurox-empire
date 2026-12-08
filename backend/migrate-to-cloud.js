'use strict';
const fs=require('node:fs');
const path=require('node:path');
require('dotenv').config({path:path.join(__dirname,'.env'),quiet:true});
const {createCloudStore}=require('./cloud-store');
const Database=require('better-sqlite3');
async function main(){
  if(!process.env.DATABASE_URL)throw new Error('Set DATABASE_URL privately');
  const paths=[process.env.NEUROX_DB_PATH,path.join(__dirname,'neurox.db'),path.join(__dirname,'..','neurox.db')].filter(Boolean);
  const source=paths.find(p=>fs.existsSync(p));
  if(!source)throw new Error('No local database found');
  const db=new Database(source,{readonly:true,fileMustExist:true});
  let rows,rates,batches;
  try{
    const data=db.transaction(()=>({
      rows:db.prepare('SELECT * FROM game_progress').all(),
      rates:db.prepare('SELECT * FROM game_rate').all(),
      batches:db.prepare('SELECT * FROM game_batches WHERE created_at>?').all(Date.now()-172800000)
    }))();
    ({rows,rates,batches}=data);
  }finally{db.close()}
  const cloud=await createCloudStore();
  try{
    const result=await cloud.importSQLite(rows,rates,batches);
    console.log('MIGRATION OK: imported '+result.imported+' accounts, skipped '+result.skipped+' already-existing accounts');
  }finally{await cloud.close()}
}
main().catch(e=>{console.error('Migration failed:',e.code||e.name);process.exitCode=1});
