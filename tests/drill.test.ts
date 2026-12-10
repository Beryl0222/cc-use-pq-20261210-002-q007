import assert from "node:assert/strict";
import { test } from "node:test";
import { drill } from "../src/reports/drill.js";
import { inspect,preview } from "../src/reports/inspect.js";
import { reserves } from "../src/reports/reserve.js";
import { inspect as inspectRule } from "../src/reports/inspect.js";
import { query,rule,sample } from "./example.js";

function roster(input:unknown) {
  return drill(inspect(rule,sample(),query),input);
}

test("a silent roster rehearses nothing and keeps the ordinary line",()=>{
  const view=inspect(rule,sample(),query);
  const silent=drill(view,[]);
  assert.deepEqual(silent.groups,[]);
  assert.deepEqual(silent.blockers,[]);
  assert.deepEqual(silent.line.best,view.overall.best);
  assert.deepEqual(silent.line.shared,view.overall.shared);
  const named=drill(view,{absences:[]});
  assert.deepEqual(named.line,silent.line);
});

test("one absent group takes every channel it observes at every station",()=>{
  const view=inspect(rule,sample(),query);
  const east=view.stations.find(row=>row.station==="River")!;
  const result=roster(["East"]);
  assert.deepEqual(result.groups[0].absent,[{start:0,end:50}]);
  assert.deepEqual(result.groups[0].observers,["East"]);
  assert.deepEqual(result.groups[0].changedStations,["Hill","River"]);
  assert.deepEqual(result.line.shared,[]);
  assert.equal(result.line.best,null);
  assert.deepEqual(result.groups[0].changes.find(row=>row.station==="River"),{
    station:"River",start:12,end:45,
    before:{channels:["R1","R2"],trials:["RiverOne","RiverTwo"],households:["Red","Green"],teams:["Amber","Dawn"]},
    after:null,
  });
  assert.deepEqual(east.intervals,[{start:12,end:45}]);
});

test("a group away for one block leaves only the honest remainder",()=>{
  const north=roster(["North"]).groups[0];
  assert.deepEqual(north.line.shared,[{start:18,end:35}]);
  assert.deepEqual(north.line.best,{start:18,end:35});
  const south=roster([{group:"South",windows:[[20,50]]}]).groups[0];
  assert.deepEqual(south.line.shared,[{start:12,end:20},{start:22,end:25}]);
  assert.equal(south.line.best,null);
  assert.deepEqual(south.line.ready,[]);
  assert.deepEqual(south.changes.map(row=>[row.station,row.start,row.end]),[
    ["Hill",25,35],["River",20,22],["River",22,45],
  ]);
  const block=roster([{group:"South",windows:[{start:20,end:22}]}]).groups[0];
  assert.deepEqual(block.changes.map(row=>[row.station,row.start,row.end]),[["River",20,22]]);
  assert.deepEqual(block.line.shared,[{start:12,end:20},{start:22,end:35}]);
  assert.deepEqual(block.line.best,{start:22,end:35});
});

test("two groups are intersected and a single window needs every one of them",()=>{
  const both=roster([{group:"East",windows:[[0,30]]},{group:"North",windows:[[20,50]]}]);
  assert.deepEqual(both.line.shared,[{start:30,end:35}]);
  assert.equal(both.line.best,null);
  assert.deepEqual(both.line.ready,[]);
  assert.deepEqual(both.blockers.map(row=>[row.station,row.start,row.end,row.group]),
    [["River",22,30,"East"]]);
  const team=roster(["Amber"]);
  assert.deepEqual(team.groups[0].observers,["East"]);
  const wide=roster(["Night"]);
  assert.deepEqual(wide.groups[0].observers,["North"]);
  assert.deepEqual(wide.line.best,{start:18,end:35});
});

test("the remaining channels that stop being independent name their real station and interval",()=>{
  const result=roster(["East"]);
  assert.deepEqual(result.blockers,[{
    station:"River",start:22,end:45,group:"East",reason:"shared_household",
    channels:["R2","R3"],households:["Green","Green"],teams:["Dawn","Night"],removed:["R1"],
  }]);
  const quiet=roster(["North"]);
  assert.deepEqual(quiet.blockers,[]);
  const claimed=reserves(inspect(rule,sample(),query),query).stations
    .find(row=>row.station==="River")!.segments.find(row=>row.start===22)!;
  assert.deepEqual(claimed.noOptionAfterLoss,["R1"]);
});

test("an absent group blocks nothing when the remaining channels pair independently",()=>{
  const single=roster([{group:"South",windows:[[22,25]]}]).groups[0];
  assert.deepEqual(single.blockers,[]);
  assert.deepEqual(single.line.shared,[{start:12,end:35}]);
  const east=roster([{group:"East",windows:[[12,22]]}]).groups[0];
  assert.deepEqual(east.changes.map(row=>[row.station,row.start,row.end]),[
    ["Hill",12,18],["Hill",18,22],["River",12,22],
  ]);
  assert.deepEqual(east.line.shared,[{start:22,end:35}]);
});

test("a declared observer list and team label address the same absence",()=>{
  const byTeam=drill(inspect(rule,sample(),query),{absences:[{group:"NightShift",team:"Night"}]});
  assert.deepEqual(byTeam.groups[0].observers,["North"]);
  assert.deepEqual(byTeam.line.best,{start:18,end:35});
  const own=drill(inspect(rule,sample(),query),{absences:[{group:"Dawn",team:"Dawn"}]});
  assert.deepEqual(own.groups[0].observers,["South"]);
  const explicit=drill(inspect(rule,sample(),query),{absences:[
    {group:"NightShift",team:"Night",observers:["North"],windows:[]},
  ]});
  assert.deepEqual(explicit.groups,[]);
  assert.deepEqual(explicit.line.best,{start:12,end:35});
  const narrower=drill(inspect(rule,sample(),query),{absences:[
    {group:"NightShift",team:"Night",observers:["North"],windows:[[0,18]]},
  ]});
  assert.deepEqual(narrower.groups[0].observers,["North"]);
  assert.deepEqual(narrower.line.best,{start:18,end:35});
  assert.throws(()=>roster({night_shift:{windows:[[0,50]]}}),/authorized observer group/);
  assert.throws(()=>drill(inspect(rule,sample(),query),["night_shift"]),/authorized observer group/);
  assert.throws(()=>drill(inspect(rule,sample(),query),{absences:[{group:"East",observers:["Check"]}]}),
    /unauthorized observer/);
});

test("window text, reversed readers and absent groups stay byte-stable",async()=>{
  const input=[{group:"East",windows:"5-30"}];
  const view=inspect(rule,sample(1),query);
  const first=drill(view,input);
  assert.deepEqual(first.groups[0].absent,[{start:5,end:30}]);
  const again=drill(inspect(rule,sample(4096).reverse(),query),input);
  assert.deepEqual(again,first);
});

test("the rehearsal only reports line-wide windows when every absence shares one",()=>{
  const result=roster([{group:"East",windows:[[0,20]]},{group:"North",windows:[[20,30]]}]);
  assert.deepEqual(result.line.shared,[{start:20,end:35}]);
  assert.deepEqual(result.groups.map(row=>row.line.best),[
    {start:20,end:35},{start:12,end:35},
  ]);
  const none=roster([{group:"East",windows:[[0,20]]},{group:"North",windows:[[25,35]]}]);
  assert.deepEqual(none.line.shared,[{start:20,end:35}]);
  assert.deepEqual(result.line.shared,none.line.shared);
  const alone=roster([{group:"North",windows:[[25,35]]}]);
  assert.deepEqual(alone.groups[0].line.shared,[{start:12,end:35}]);
  assert.deepEqual(alone.line.shared,[{start:12,end:35}]);
  const plain=preview(inspect(rule,sample(),query));
  assert.deepEqual(plain.line.best,{start:12,end:35});
  assert.deepEqual(inspectRule(rule,sample(),query).overall.best,plain.line.best);
});

test("a group whose entire station disappears is never a false dependency",()=>{
  const result=roster([{group:"South",windows:[[0,20]]}]);
  assert.deepEqual(result.groups[0].stations.map(row=>[row.station,row.windows]),[
    ["River",[{start:20,end:45}]],
  ]);
  assert.deepEqual(result.blockers,[]);
  assert.deepEqual(result.line.shared,[{start:20,end:35}]);
  const empty=roster([{group:"East",windows:[[0,50]]}]);
  assert.deepEqual(empty.groups[0].stations.map(row=>[row.station,row.windows]),[
    ["Hill",[{start:18,end:25}]],["River",[]],
  ]);
  assert.deepEqual(empty.blockers.map(row=>row.station),["River"]);
});
