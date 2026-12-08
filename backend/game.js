'use strict';
// Authoritative game rules: no user-supplied balance, level, energy, or clock.
const {randomInt}=require('node:crypto');
const defs=[[500,100],[2500,600],[10000,3000],[50000,20000]];
const day=now=>new Date(now).toISOString().slice(0,10);
const defaults=now=>({coins:0,level:1,energy:1000,taps:0,daily:'',mission:'',day:day(now),last:now,owned:[0,0,0,0],chest:'',streak:0,turboDay:'',turboUntil:0});
const base=s=>s.level*10+defs.reduce((a,d,i)=>a+d[1]*s.owned[i],0);
const mult=(s,now)=>now<s.turboUntil?3:1;
function accrue(s,now){
  if(s.day!==day(now)){s.day=day(now);s.taps=0}
  const start=Math.max(Math.min(s.last,now),now-43200000);
  const ms=now-start, boost=Math.max(0,Math.min(now,s.turboUntil)-start);
  const earned=base(s)*(ms+2*boost)/3600000;
  s.coins+=earned;s.energy=Math.min(1000,s.energy+ms/1000);s.last=now;
  return earned;
}
function apply(s,a,now,rate){
  switch(a.type){
    case 'tap':
      if(rate.tokens<1||s.energy<1)return false;
      rate.tokens--;s.energy--;s.coins+=s.level*mult(s,now);s.taps++;return true;
    case 'upgrade': {
      const cost=Math.floor(100*1.8**(s.level-1));
      if(s.level>=100||s.coins<cost)return false;
      s.coins-=cost;s.level++;return true;
    }
    case 'buy': {
      const i=a.i;
      if(!Number.isInteger(i)||i<0||i>=defs.length||s.owned[i]>=100)return false;
      const cost=Math.floor(defs[i][0]*1.65**s.owned[i]);
      if(s.coins<cost)return false;
      s.coins-=cost;s.owned[i]++;return true;
    }
    case 'daily':
      if(s.daily===day(now))return false;
      s.streak=s.daily===day(now-86400000)?s.streak+1:1;
      s.coins+=250+50*Math.min(6,s.streak-1);s.daily=day(now);return true;
    case 'mission':
      if(s.taps<100||s.mission===day(now))return false;
      s.coins+=150;s.mission=day(now);return true;
    case 'chest':
      if(s.chest===day(now))return false;
      s.coins+=randomInt(100,501);s.chest=day(now);return true;
    case 'turbo':
      if(s.turboDay===day(now)||mult(s,now)>1)return false;
      s.turboDay=day(now);s.turboUntil=now+60000;return true;
    default:return false;
  }
}
module.exports={defaults,accrue,apply};
