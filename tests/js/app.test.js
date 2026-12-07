// Controller integration with a small DOM surface and controlled network. Real
// browser acceptance steps are also documented in docs/testing.md.
import test from "node:test";
import assert from "node:assert/strict";
import { MemoryStorage } from "./storage.js";
import { createDOM, contents } from "./dom.js";
import { statsFixture } from "./chart-fixture.js";
import { rhythmFixture, qualityFixture } from "./personality-fixture.js";
import { descendants } from "./dom.js";

async function boot({usersAvailable=true, idleDetector=null, timerRecord={version:0,state:null}, sessionsByRange=null}={}) {
  const events={},intervals=[],alerts=[],posted=[],chartRequests=[],leaderboardRequests=[],sessionRequests=[],timerPuts=[];
  const originalNow=Date.now;
  let now=originalNow();
  Date.now=()=>now;
  const {node,Element,document}=createDOM();
  globalThis.Node=Element;
  globalThis.document=document;
  globalThis.window={location:{origin:"http://localhost:8000"},addEventListener(k,fn){events[k]=fn;}};
  globalThis.location={search:""};
  globalThis.localStorage=new MemoryStorage();
  globalThis.alert=msg=>alerts.push(msg);
  globalThis.confirm=()=>true;
  if(idleDetector) globalThis.IdleDetector = idleDetector;
  const originalInterval=globalThis.setInterval;
  globalThis.setInterval=(fn,ms)=>{intervals.push({fn,ms});};
  let online=true,userCalls=0;
  globalThis.fetch=async (url,options)=>{
    if(url.pathname.startsWith("/api/timer-state")){
      if(options?.method==="PUT"){
        const body=JSON.parse(options.body);timerPuts.push(body);
        if(body.base_version!==timerRecord.version)return {ok:false,status:409,statusText:"Conflict",json:async()=>({detail:"conflict",code:"timer_state_conflict"})};
        timerRecord={version:timerRecord.version+1,state:body.state};
      }
      return {ok:true,json:async()=>({user_id:1,version:timerRecord.version,state:timerRecord.state,server_time_ms:Date.now()})};
    }
    if(options?.method==="POST"&&url.pathname==="/api/focus-sessions"){
      posted.push(JSON.parse(options.body));
      return {ok:true,json:async()=>({saved:true})};
    }
    if(url.pathname==="/api/users"){userCalls++;if(!usersAvailable)throw Error("offline");}
    if(!online)throw Error("offline");
    if(url.pathname==="/api/focus-stats/dates") return {ok:true,json:async()=>({timezone:"America/Chicago",dates:["2026-11-13","2026-11-11"]})};
    if(url.pathname==="/api/focus-stats"){
      chartRequests.push(url);
      return {ok:true,json:async()=>statsFixture(url.searchParams.get("period"))};
    }
    if(url.pathname==="/api/leaderboards")leaderboardRequests.push(url);
    if(url.pathname==="/api/focus-sessions"){
      sessionRequests.push(url);
      if(sessionsByRange){
        const key=`${url.searchParams.get("start_date")}..${url.searchParams.get("end_date")}`;
        return {ok:true,json:async()=>sessionsByRange(url,key)};
      }
    }
    const data=url.pathname==="/api/users"?[{id:1,display_name:"Yinkun"},{id:2,display_name:"Ruiping"}]:url.pathname==="/api/health"?{status:"ok"}:url.pathname==="/api/focus-sessions"?[{focus_seconds:60}]:{metric:url.searchParams.get("metric"),period_start:"2026-11-11",period_end_exclusive:"2026-11-12",timezone:"America/Chicago",entries:[{user_id:1,display_name:"Yinkun",duration_seconds:1500,rank:1,data_status:"available",days_with_data:1,days_expected:1}]};
    if(url.pathname==="/api/leaderboards") {
      const period=url.searchParams.get("period");
      const key=period==="week"?"flexible":period==="month"?"discovering":url.searchParams.get("date")==="2026-11-13"?"night_owl":"early_bird";
      data.entries[0].rhythm=rhythmFixture(key,period);
      data.entries[0].quality=qualityFixture(period==="week"?4:2);
    }
    return {ok:true,json:async()=>data};
  };
  await import(`../../app/static/js/app.js?test=${Math.random()}`);
  const settle=async()=>{for(let i=0;i<6;i++)await new Promise(resolve=>setTimeout(resolve,0));};
  await settle();
  return {node,document,events,intervals,alerts,posted,chartRequests,leaderboardRequests,sessionRequests,timerPuts,settle,advance:ms=>{now+=ms;},get userCalls(){return userCalls;},setOnline:v=>{online=v;},setUsers:v=>{usersAvailable=v;},cleanup:()=>{if(idleDetector) delete globalThis.IdleDetector;globalThis.setInterval=originalInterval;Date.now=originalNow;}};
}

test("chart date and both sets of period controls update leaderboard personalities together",async()=>{
  const app=await boot();
  try{
    const personality=()=>descendants(app.node("lb-list")).find(n=>n.className==="personality-icon").getAttribute("aria-label");
    app.node("chart-date").value="2026-11-13";app.node("chart-date").events.change();await app.settle();
    assert.equal(app.leaderboardRequests.at(-1).searchParams.get("date"),"2026-11-13");
    assert.equal(personality(),"Focus personality: Night Owl");
    const weekly=app.node("leaderboard").querySelectorAll("[data-period]").find(n=>n.dataset.period==="week");
    weekly.events.click();await app.settle();
    assert.equal(app.node("chart-week").getAttribute("aria-pressed"),"true");
    assert.equal(app.leaderboardRequests.at(-1).searchParams.get("period"),"week");
    assert.equal(app.leaderboardRequests.at(-1).searchParams.get("date"),app.chartRequests.at(-1).searchParams.get("date"));
    assert.equal(personality(),"Focus personality: Flexible Focuser");
    app.node("chart-month").events.click();await app.settle();
    assert.equal(app.leaderboardRequests.at(-1).searchParams.get("period"),"month");
    assert.equal(personality(),"Focus personality: Discovering Your Rhythm");
  }finally{app.cleanup();}
});

test("disconnect clears statistics and old ranks",async()=>{
  const app=await boot();
  try{
    assert.equal(app.node("stat-today").textContent,"25m");
    assert.equal(app.node("stat-count").textContent,"1");
    assert.equal(app.node("lb-list").children[0].className,"lb-entry me first");
    app.setOnline(false);app.events.offline();
    await app.intervals.find(i=>i.ms===60000).fn();await app.settle();
    assert.equal(app.node("connection-text").textContent,"Offline");
    assert.equal(app.node("stat-today").textContent,"—");
    assert.match(app.node("lb-list").children[0].children[0].textContent,/Cannot reach/);
    assert.match(contents(app.node("chart-plot")),/Cannot reach/);
    assert.equal(app.node("chart-legend").children.length,0);
  }finally{app.cleanup();}
});

test("switching personal users leaves the same two-user chart unchanged",async()=>{
  const app=await boot();
  try{
    const before=contents(app.node("chart-legend")),requests=app.chartRequests.length;
    assert.match(before,/Yinkun/);assert.match(before,/Ruiping/);
    app.node("user-select").value="2";
    app.node("user-select").events.change();await app.settle();
    assert.equal(contents(app.node("chart-legend")),before);
    assert.equal(app.chartRequests.length,requests);
    assert.ok(app.chartRequests.every(url=>!url.searchParams.has("user_id")));
  }finally{app.cleanup();}
});

test("failed user lookup recovers after reconnect without page reload",async()=>{
  const app=await boot({usersAvailable:false});
  try{
    const attempts=app.userCalls;
    assert.equal(app.node("user-select").children.length,0);
    app.setUsers(true);await app.events.online();await app.settle();
    assert.ok(app.userCalls>attempts);
    assert.equal(app.node("user-select").children.length,2);
    app.node("btn-primary").events.click();await app.settle();
    assert.equal(app.alerts.length,0);
    assert.equal(app.node("phase").textContent,"Focus");
  }finally{app.cleanup();}
});

test("count-up Stop & save uploads actual elapsed time without starting a break",async()=>{
  const app=await boot();
  try{
    app.node("mode-countup").events.click();await app.settle();
    assert.equal(app.node("clock").textContent,"00:00");
    app.node("btn-primary").events.click();await app.settle();
    app.advance(12500);
    await app.intervals.find(i=>i.ms===250).fn();
    assert.equal(app.node("clock").textContent,"00:12");
    assert.equal(app.node("btn-stop").disabled,false);
    app.node("btn-stop").events.click();await app.settle();
    assert.equal(app.posted.length,1);
    assert.equal(app.posted[0].mode,"countup");
    assert.equal(app.posted[0].focus_seconds,12);
    assert.equal(app.posted[0].target_seconds,7200);
    assert.equal(app.node("phase").textContent,"Ready");
    assert.match(app.node("timer-message").textContent,/Count-up session complete/);
  }finally{app.cleanup();}
});

test("screen lock pauses timer with explanatory hint, and unlock auto-resumes", async () => {
  let detectorInstance = null;
  class MockIdleDetector {
    constructor() {
      this.screenState = "unlocked";
      this.listeners = {};
      detectorInstance = this;
    }
    static async requestPermission() { return "granted"; }
    addEventListener(k, fn) { (this.listeners[k] = this.listeners[k] || []).push(fn); }
    async start() {}
    emit(state) {
      this.screenState = state;
      for (const fn of this.listeners.change || []) fn();
    }
  }

  const app = await boot({ idleDetector: MockIdleDetector });
  try {
    app.node("btn-primary").events.click();
    await app.settle();
    assert.equal(app.node("phase").textContent, "Focus");
    assert.ok(detectorInstance !== null);

    // Screen locks
    detectorInstance.emit("locked");
    await app.settle();
    assert.equal(app.node("phase").textContent, "Paused");
    assert.match(app.node("timer-hint").textContent, /screen was locked/);

    // Clock advancement while locked does not run down remaining time
    app.advance(10000);
    await app.intervals.find(i => i.ms === 250).fn();
    await app.settle();
    assert.equal(app.node("phase").textContent, "Paused");

    // Screen unlocks
    detectorInstance.emit("unlocked");
    await app.settle();
    assert.equal(app.node("phase").textContent, "Focus");
  } finally {
    app.cleanup();
  }
});

test("user manual pause is not auto-resumed on screen unlock in UI", async () => {
  let detectorInstance = null;
  class MockIdleDetector {
    constructor() {
      this.screenState = "unlocked";
      this.listeners = {};
      detectorInstance = this;
    }
    static async requestPermission() { return "granted"; }
    addEventListener(k, fn) { (this.listeners[k] = this.listeners[k] || []).push(fn); }
    async start() {}
    emit(state) {
      this.screenState = state;
      for (const fn of this.listeners.change || []) fn();
    }
  }

  const app = await boot({ idleDetector: MockIdleDetector });
  try {
    app.node("btn-primary").events.click();
    await app.settle();
    assert.equal(app.node("phase").textContent, "Focus");

    // User manually clicks pause
    app.node("btn-primary").events.click();
    await app.settle();
    assert.equal(app.node("phase").textContent, "Paused");
    assert.doesNotMatch(app.node("timer-hint").textContent, /screen was locked/);

    // Screen locks and unlocks
    detectorInstance.emit("locked");
    await app.settle();
    detectorInstance.emit("unlocked");
    await app.settle();

    // Still paused because it was a manual pause
    assert.equal(app.node("phase").textContent, "Paused");
  } finally {
    app.cleanup();
  }
});

test("count-up screen lock pauses timer with explanatory hint, and unlock auto-resumes", async () => {
  let detectorInstance = null;
  class MockIdleDetector {
    constructor() {
      this.screenState = "unlocked";
      this.listeners = {};
      detectorInstance = this;
    }
    static async requestPermission() { return "granted"; }
    addEventListener(k, fn) { (this.listeners[k] = this.listeners[k] || []).push(fn); }
    async start() {}
    emit(state) {
      this.screenState = state;
      for (const fn of this.listeners.change || []) fn();
    }
  }

  const app = await boot({ idleDetector: MockIdleDetector });
  try {
    app.node("mode-countup").events.click();
    await app.settle();
    assert.equal(app.node("clock").textContent, "00:00");

    app.node("btn-primary").events.click();
    await app.settle();
    assert.equal(app.node("phase").textContent, "Count up");
    assert.ok(detectorInstance !== null);

    app.advance(12500);
    await app.intervals.find(i => i.ms === 250).fn();
    assert.equal(app.node("clock").textContent, "00:12");

    // Screen locks
    detectorInstance.emit("locked");
    await app.settle();
    assert.equal(app.node("phase").textContent, "Paused");
    assert.match(app.node("timer-hint").textContent, /screen was locked/);

    // Advance clock while locked
    app.advance(20000);
    await app.intervals.find(i => i.ms === 250).fn();
    await app.settle();
    assert.equal(app.node("clock").textContent, "00:12");
    assert.equal(app.node("phase").textContent, "Paused");

    // Screen unlocks
    detectorInstance.emit("unlocked");
    await app.settle();
    assert.equal(app.node("phase").textContent, "Count up");

    // Advance running clock
    app.advance(8000);
    await app.intervals.find(i => i.ms === 250).fn();
    assert.equal(app.node("clock").textContent, "00:20");

    // Stop & save
    app.node("btn-stop").events.click();
    await app.settle();
    assert.equal(app.posted.length, 1);
    assert.equal(app.posted[0].mode, "countup");
    assert.equal(app.posted[0].focus_seconds, 20);
    assert.equal(app.node("phase").textContent, "Ready");
  } finally {
    app.cleanup();
  }
});

test("a session started on another device shows up on load, and Pause here is shared",async()=>{
  const startedAt=Date.now()-5*60000;
  const app=await boot({timerRecord:{version:3,state:{state:"FOCUSING",mode:"pomodoro",userId:1,
    sessionId:"6f1d2b2e-8d41-4c8e-9c0a-1f7d2f0b9a11",startedAtMs:startedAt,targetMs:25*60000,accumulatedMs:0,
    segmentStartMs:startedAt,completedAtMs:null,pausedByLock:false,activeSegments:[],controllerId:"the-mac"}}});
  try{
    assert.equal(app.node("phase").textContent,"Focus");
    assert.equal(app.node("clock").textContent,"20:00");
    assert.equal(app.node("user-select").disabled,true);
    app.node("btn-primary").events.click();
    for(let i=0;i<4;i++)await app.settle();
    assert.equal(app.node("phase").textContent,"Paused");
    const put=app.timerPuts.at(-1);
    assert.equal(put.base_version,3);
    assert.equal(put.state.state,"PAUSED");
    assert.equal(put.state.sessionId,"6f1d2b2e-8d41-4c8e-9c0a-1f7d2f0b9a11");
    assert.notEqual(put.state.controllerId,"the-mac");     // this browser now controls the session
    assert.equal("lastRunningAtMs" in put.state,false);
  }finally{app.cleanup();}
});

test("Your stats renders today and weekly Focus quality, switches session history range, and clears offline",async()=>{
  const todaySession={
    id:"today-1",mode:"countup",started_at_utc:"2026-11-11T15:00:00Z",completed_at_utc:"2026-11-11T15:35:00Z",
    focus_seconds:1800,segment_count:2,interruption_count:1,avg_segment_seconds:900,
    segments:[{duration_seconds:1200},{duration_seconds:600}],
  };
  const earlierWeekSession={
    id:"week-1",mode:"pomodoro",started_at_utc:"2026-11-09T15:00:00Z",completed_at_utc:"2026-11-09T15:25:00Z",
    focus_seconds:1500,segment_count:1,interruption_count:0,avg_segment_seconds:1500,
    segments:[{duration_seconds:1500}],
  };
  const app=await boot({
    sessionsByRange:(url)=>url.searchParams.get("start_date")===url.searchParams.get("end_date")
      ?[todaySession]:[todaySession,earlierWeekSession],
  });
  try{
    assert.equal(app.node("stat-interruptions-today").textContent,"0.5");
    assert.equal(app.node("stat-interruptions-today-sub").textContent,"per session · 1 pause/lock");
    assert.equal(app.node("stat-continuous-today").textContent,"16m 40s");
    assert.equal(app.node("stat-continuous-today-sub").textContent,"longest 25m");
    assert.equal(app.node("stat-interruptions-week").textContent,"0.3");
    assert.equal(app.node("stat-continuous-week").textContent,"20m");

    assert.equal(app.node("sessions-summary").textContent,"Today's sessions (1)");
    assert.match(contents(app.node("sessions-list")),/1 interruption.*avg 15m.*Continuous stretches \(2\): 20m · 10m/);

    app.node("sessions-range-week").events.click();
    await app.settle();
    assert.equal(app.node("sessions-range-week").getAttribute("aria-pressed"),"true");
    assert.equal(app.node("sessions-summary").textContent,"This week's sessions (2)");
    assert.match(contents(app.node("sessions-list")),/0 interruptions/);

    app.setOnline(false);app.events.offline();
    assert.equal(app.node("stat-interruptions-today").textContent,"—");
    assert.equal(app.node("stat-continuous-week").textContent,"—");
    assert.match(contents(app.node("sessions-list")),/Server unavailable/);
  }finally{app.cleanup();}
});
