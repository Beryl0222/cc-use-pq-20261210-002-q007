import type { Decision } from "../training/approval.js";
import { id,lex,obj } from "../training/fields.js";
import {
  gaps,joinWindows,overlap,window,type Rules,type Station,type Window,
} from "../training/policy.js";
import type { Inspection } from "./inspect.js";

/**
 * Paper absence drill for one teaching line.
 *
 * A registered absence belongs to an observation group (one observer, a team
 * of observers, or an explicit observer list).  When that group is away every
 * channel it observes disappears together, at every station it covers, for
 * each registered absence block.  This module has no equipment, power or
 * control interface; it only rearranges paper evidence.
 */

interface Lane {
  id:string;
  household:string;
  observer:string;
  team:string;
}

export interface PairView {
  channels:[string,string];
  trials:[string,string];
  households:[string,string];
  teams:[string,string];
}

export interface Change {
  station:string;
  start:number;
  end:number;
  before:PairView|null;
  after:PairView|null;
}

export interface Blocker {
  station:string;
  start:number;
  end:number;
  group:string;
  reason:"shared_household"|"shared_team"|"not_independent";
  channels:string[];
  households:string[];
  teams:string[];
  removed:string[];
}

interface Segment {
  start:number;
  end:number;
  picks:(Decision|null)[];
  pair:PairView|null;
}

export interface LineView {
  shared:Window[];
  ready:Window[];
  best:Window|null;
  duration:number;
  unavailable:Window[];
}

interface StationLine {
  station:string;
  changed:boolean;
  windows:Window[];
  missing:Window[];
}

interface Scenario {
  group:string;
  observers:string[];
  absent:Window[];
  line:LineView;
  changes:Change[];
  changedStations:string[];
  stations:StationLine[];
  blockers:Blocker[];
}

interface Absence {
  label:string;
  observers:Set<string>|null;
  team:string|null;
  windows:Window[];
}

const MAX_BLOCKS=20000;

/* A small index heap keeps the first still-covering trial per channel. */
class IndexHeap {
  private readonly data:number[]=[];

  get size() {
    return this.data.length;
  }

  peek() {
    return this.data[0];
  }

  push(value:number) {
    const data=this.data;
    data.push(value);
    let at=data.length-1;
    while (at>0) {
      const parent=(at-1)>>1;
      if (data[parent]<=data[at]) break;
      [data[parent],data[at]]=[data[at],data[parent]];
      at=parent;
    }
  }

  pop() {
    const data=this.data;
    const first=data[0];
    const last=data.pop()!;
    if (data.length) {
      data[0]=last;
      let at=0;
      for (;;) {
        const left=at*2+1,right=left+1;
        let small=at;
        if (left<data.length && data[left]<data[small]) small=left;
        if (right<data.length && data[right]<data[small]) small=right;
        if (small===at) break;
        [data[small],data[at]]=[data[at],data[small]];
        at=small;
      }
    }
    return first;
  }
}

function teamMap(rules:Rules) {
  return new Map(rules.publishers.map(row=>[row.id,row.team]));
}

function lanesOf(station:Station,teams:ReadonlyMap<string,string>):Lane[] {
  return station.channels.map(channel=>({
    id:channel.id,household:channel.household,observer:channel.observer,
    team:teams.get(channel.observer)!,
  }));
}

function pairOf(lanes:Lane[],picks:(Decision|null)[]):PairView|null {
  for (let left=0;left<lanes.length;left++) {
    const a=picks[left];
    if (!a) continue;
    for (let right=left+1;right<lanes.length;right++) {
      const b=picks[right];
      if (!b) continue;
      if (lanes[left].household===lanes[right].household) continue;
      if (lanes[left].team===lanes[right].team) continue;
      return {
        channels:[lanes[left].id,lanes[right].id],
        trials:[a.row.name,b.row.name],
        households:[lanes[left].household,lanes[right].household],
        teams:[lanes[left].team,lanes[right].team],
      };
    }
  }
  return null;
}

function samePair(a:PairView|null,b:PairView|null) {
  if (!a || !b) return a===b;
  return a.channels[0]===b.channels[0] && a.channels[1]===b.channels[1] &&
    a.trials[0]===b.trials[0] && a.trials[1]===b.trials[1];
}

/*
 * One station timeline.  Boundaries come from every eligible trial of the
 * station; a sweep then elects, for each elementary slot, the first covering
 * trial on each channel exactly as the ordinary coverage report does.
 */
function timeline(station:Station,decisions:Decision[],span:Window,teams:ReadonlyMap<string,string>) {
  const lanes=lanesOf(station,teams);
  const relevant=decisions.filter(row=>row.row.station===station.id &&
    row.status==="eligible" && overlap(row.row,span));
  const perChannel=station.channels.map(channel=>relevant.filter(row=>row.row.channel===channel.id));
  const marks=new Set([span.start,span.end]);
  for (const row of relevant) {
    const clipped=overlap(row.row,span)!;
    marks.add(clipped.start);
    marks.add(clipped.end);
  }
  const points=[...marks].sort((a,b)=>a-b);
  const state=perChannel.map(()=>({at:0,heap:new IndexHeap()}));
  const segments:Segment[]=[];
  for (let n=1;n<points.length;n++) {
    const start=points[n-1],end=points[n];
    const picks:(Decision|null)[]=[];
    for (const [index,rows] of perChannel.entries()) {
      const cursor=state[index];
      while (cursor.at<rows.length && rows[cursor.at].row.start<=start) {
        cursor.heap.push(cursor.at);
        cursor.at++;
      }
      while (cursor.heap.size && rows[cursor.heap.peek()].row.end<=start) cursor.heap.pop();
      picks.push(cursor.heap.size ? rows[cursor.heap.peek()] : null);
    }
    segments.push({start,end,picks,pair:pairOf(lanes,picks)});
  }
  return {lanes,segments};
}

function intervalsOf(segments:Segment[]) {
  return joinWindows(segments.filter(row=>row.pair).map(({start,end})=>({start,end})));
}

function intersect(left:Window[],right:Window[]) {
  const result:Window[]=[];
  let a=0,b=0;
  while (a<left.length && b<right.length) {
    const shared=overlap(left[a],right[b]);
    if (shared) result.push(shared);
    if (left[a].end<right[b].end) a++;
    else b++;
  }
  return result;
}

function lineOf(shared:Window[],duration:number,span:Window):LineView {
  const ready=shared.filter(row=>row.end-row.start>=duration);
  const best=ready.slice().sort((a,b)=>(b.end-b.start)-(a.end-a.start)||a.start-b.start)[0]??null;
  return {shared,ready,best,duration,unavailable:gaps(span,shared)};
}

function split(segments:Segment[],blocks:Window[]) {
  const result:{start:number;end:number;base:Segment;inside:boolean}[]=[];
  let first=0;
  for (const segment of segments) {
    while (first<blocks.length && blocks[first].end<=segment.start) first++;
    let cursor=segment.start;
    let at=first;
    while (at<blocks.length && blocks[at].start<segment.end) {
      const block=blocks[at];
      if (block.end<=cursor) {
        at++;
        continue;
      }
      if (block.start>cursor) {
        const end=Math.min(block.start,segment.end);
        result.push({start:cursor,end,base:segment,inside:false});
        cursor=end;
        if (cursor>=segment.end) break;
      }
      if (block.start<=cursor && block.end>cursor) {
        const end=Math.min(block.end,segment.end);
        result.push({start:cursor,end,base:segment,inside:true});
        cursor=end;
        if (cursor>=segment.end) break;
      }
      at++;
    }
    if (cursor<segment.end) result.push({start:cursor,end:segment.end,base:segment,inside:false});
  }
  return result;
}

function dependencyReason(lanes:Lane[],picks:(Decision|null)[]) {
  const available=lanes.flatMap((lane,index)=>picks[index]?[lane]:[]);
  const households=[...new Set(available.map(row=>row.household))].sort(lex);
  const teams=[...new Set(available.map(row=>row.team))].sort(lex);
  const reason=households.length===1 ? "shared_household" as const :
    teams.length===1 ? "shared_team" as const : "not_independent" as const;
  return {
    reason,
    channels:available.map(row=>row.id),
    households:available.map(row=>row.household),
    teams:available.map(row=>row.team),
  };
}

function sameText(a:string[],b:string[]) {
  return a.length===b.length && a.every((value,index)=>value===b[index]);
}

function addChange(list:Change[],station:string,start:number,end:number,before:PairView|null,after:PairView|null) {
  if (samePair(before,after)) return;
  const last=list.at(-1);
  if (last && last.station===station && last.end===start && samePair(last.before,before) && samePair(last.after,after)) {
    last.end=end;
    return;
  }
  list.push({station,start,end,before,after});
}

function addBlocker(list:Blocker[],station:string,group:string,start:number,end:number,
  detail:ReturnType<typeof dependencyReason>,removed:string[]) {
  const last=list.at(-1);
  if (last && last.station===station && last.group===group && last.end===start &&
    last.reason===detail.reason && sameText(last.channels,detail.channels) &&
    sameText(last.removed,removed)) {
    last.end=end;
    return;
  }
  list.push({station,start,end,group,...detail,removed});
}

function parsePoint(value:unknown,name:string):Window {
  if (typeof value==="string") {
    const match=/^\s*(\d+)\s*[-~,]\s*(\d+)\s*$/.exec(value);
    if (!match) throw new Error(name+" must be a numeric interval");
    return window(match[1],match[2]);
  }
  if (Array.isArray(value) && value.length===2 && value.every(item=>typeof item==="number" || typeof item==="string")) {
    return window(value[0],value[1]);
  }
  const row=obj(value,name);
  if (row.start!==undefined || row.end!==undefined) return window(row.start,row.end);
  if (row.from!==undefined || row.to!==undefined) return window(row.from,row.to);
  throw new Error(name+" has no start and end");
}

function windowsOf(value:unknown,span:Window):Window[] {
  if (value===undefined || value===null || value===true) return [{start:span.start,end:span.end}];
  if (value===false) return [];
  if (typeof value==="string" || (Array.isArray(value) && value.length===2 &&
    value.every(item=>typeof item==="number" || typeof item==="string"))) {
    return [parsePoint(value,"absence block")];
  }
  if (Array.isArray(value)) return value.map((item,index)=>parsePoint(item,"absence block "+(index+1)));
  const row=obj(value,"absence windows");
  if (Array.isArray(row.windows)) return windowsOf(row.windows,span);
  if (Array.isArray(row.blocks)) return windowsOf(row.blocks,span);
  if (Array.isArray(row.spans)) return windowsOf(row.spans,span);
  if (row.windows!==undefined) return windowsOf(row.windows,span);
  if (row.blocks!==undefined) return windowsOf(row.blocks,span);
  if (row.spans!==undefined) return windowsOf(row.spans,span);
  if (row.start!==undefined || row.end!==undefined || row.from!==undefined || row.to!==undefined) {
    return [parsePoint(row,"absence block")];
  }
  return [{start:span.start,end:span.end}];
}

function entriesOf(input:unknown):unknown[] {
  if (Array.isArray(input)) return input;
  const root=obj(input,"absence roster");
  const named=root.absences??root.groups??root.roster??root.entries??root.absent;
  if (Array.isArray(named)) return named;
  if (named && typeof named==="object") {
    return Object.entries(named as Record<string,unknown>).map(([group,value])=>
      value && typeof value==="object" && !Array.isArray(value) &&
      !("windows" in (value as Record<string,unknown>)) &&
      !("blocks" in (value as Record<string,unknown>)) &&
      !("spans" in (value as Record<string,unknown>)) &&
      !("start" in (value as Record<string,unknown>)) &&
      !("from" in (value as Record<string,unknown>))
        ? {...value as Record<string,unknown>,group}
        : {group,windows:value});
  }
  if (root.group!==undefined || root.observer!==undefined || root.publisher!==undefined ||
    root.team!==undefined || root.id!==undefined || root.windows!==undefined ||
    root.start!==undefined || root.from!==undefined) return [root];
  const values=Object.entries(root);
  if (!values.length) return [];
  return values.map(([group,value])=>({group,windows:value}));
}

function declaredObservers(row:Record<string,unknown>):string[]|null {
  const raw=row.observers??row.publishers??row.members;
  if (raw===undefined) return null;
  if (!Array.isArray(raw) || !raw.length) throw new Error("absence observers must be a non-empty list");
  return raw.map(item=>id(item,"absence observer"));
}

function normalise(input:unknown,span:Window):Absence[] {
  const entries=entriesOf(input);
  if (entries.length>MAX_BLOCKS) throw new Error("absence roster has too many entries");
  const groups=new Map<string,{observers:Set<string>|null;team:string|null;windows:Window[]}>();
  for (const raw of entries) {
    let label:string;
    let observers:Set<string>|null=null;
    let team:string|null=null;
    let value:unknown;
    if (typeof raw==="string") {
      label=id(raw,"absence group");
      value=undefined;
    } else {
      const row=obj(raw,"absence entry");
      const explicit=declaredObservers(row);
      const named=row.group??row.id??row.team??row.observer??row.publisher;
      label=id(named,"absence group");
      if (row.group!==undefined) {
        if (explicit) observers=new Set(explicit);
        else if (typeof row.observer==="string") observers=new Set([id(row.observer,"absence observer")]);
        else if (typeof row.publisher==="string") observers=new Set([id(row.publisher,"absence publisher")]);
        if (typeof row.team==="string") team=id(row.team,"absence team");
      }
      value=row.windows??row.blocks??row.spans??row;
    }
    const clipped=windowsOf(value,span).flatMap(row=>{
      const within=overlap(row,span);
      return within?[within]:[];
    });
    if (!clipped.length) continue;
    const known=groups.get(label)??{observers,team,windows:[]};
    if (observers) {
      if (known.observers) for (const name of observers) known.observers.add(name);
      else known.observers=observers;
    }
    known.team??=team;
    known.windows.push(...clipped);
    groups.set(label,known);
  }
  return [...groups].sort(([a],[b])=>lex(a,b)).map(([label,value])=>({
    label,observers:value.observers,team:value.team,windows:joinWindows(value.windows),
  }));
}

function observersFor(rules:Rules,absent:Absence):Set<string> {
  if (absent.observers) {
    for (const name of absent.observers) {
      const issuer=rules.publishers.find(row=>row.id===name && row.role==="observer");
      if (!issuer) throw new Error("absence group names an unauthorized observer: "+name);
    }
    return new Set(absent.observers);
  }
  if (absent.team) {
    const byTeam=rules.publishers.filter(row=>row.role==="observer" && row.team===absent.team).map(row=>row.id);
    if (!byTeam.length) throw new Error("absence group is not an authorized observer group: "+absent.label);
    return new Set(byTeam);
  }
  const direct=rules.publishers.filter(row=>row.role==="observer" &&
    (row.id===absent.label || row.team===absent.label)).map(row=>row.id);
  if (!direct.length) throw new Error("absence group is not an authorized observer group: "+absent.label);
  return new Set(direct);
}

function touchedBy(station:Station,absent:Absence) {
  return station.channels.some(channel=>absent.observers!.has(channel.observer));
}

function affectedStation(station:Station,segments:Segment[],lanes:Lane[],absent:Absence,
  span:Window,changes:Change[],blockers:Blocker[]) {
  const pieces=split(segments,absent.windows);
  const output:Segment[]=[];
  for (const piece of pieces) {
    let picks=piece.base.picks;
    let removed:string[]=[];
    if (piece.inside) {
      picks=piece.base.picks.map((row,index)=>absent.observers!.has(lanes[index].observer)?null:row);
      removed=lanes.flatMap((lane,index)=>absent.observers!.has(lane.observer) && piece.base.picks[index]?[lane.id]:[]);
      const pair=pairOf(lanes,picks);
      addChange(changes,station.id,piece.start,piece.end,piece.base.pair,pair);
      if (piece.base.pair && removed.length && !pair && picks.filter(Boolean).length>=2) {
        addBlocker(blockers,station.id,absent.label,piece.start,piece.end,
          dependencyReason(lanes,picks),removed);
      }
      output.push({start:piece.start,end:piece.end,picks,pair});
    } else {
      output.push({start:piece.start,end:piece.end,picks,pair:pairOf(lanes,picks)});
    }
  }
  return intervalsOf(output);
}

function scenarioLine(view:Inspection,absent:Absence,base:Map<string,Segment[]>,
  baseline:Map<string,Window[]>,teams:ReadonlyMap<string,string>,span:Window):Scenario {
  const changes:Change[]=[];
  const blockers:Blocker[]=[];
  const stations:StationLine[]=[];
  const byStation=new Map<string,Window[]>();
  for (const station of view.rules.stations) {
    const lanes=lanesOf(station,teams);
    const segments=base.get(station.id)!;
    const old=baseline.get(station.id)!;
    const touched=touchedBy(station,absent);
    const windows=touched ?
      affectedStation(station,segments,lanes,absent,span,changes,blockers) : old;
    byStation.set(station.id,windows);
    const changed=windows.length!==old.length || windows.some((row,index)=>{
      const prev=old[index];
      return !prev || prev.start!==row.start || prev.end!==row.end;
    });
    if (changed) stations.push({station:station.id,changed,windows,missing:gaps(span,windows)});
  }
  let shared:Window[]=[{start:span.start,end:span.end}];
  for (const station of view.rules.stations) shared=intersect(shared,byStation.get(station.id)!);
  const changedStations=[...new Set(changes.map(row=>row.station))].sort(lex);
  return {
    group:absent.label,
    observers:[...absent.observers!].sort(lex),
    absent:absent.windows,
    line:lineOf(shared,view.rules.requiredDuration,span),
    changes,changedStations,stations,blockers,
  };
}

export type Drill=ReturnType<typeof drill>;

export function drill(view:Inspection,input:unknown) {
  const span={start:view.asked.start,end:view.asked.end};
  const teams=teamMap(view.rules);
  const base=new Map<string,Segment[]>();
  const baseline=new Map<string,Window[]>();
  for (const station of view.rules.stations) {
    const {segments}=timeline(station,view.audit.decisions,span,teams);
    base.set(station.id,segments);
    baseline.set(station.id,intervalsOf(segments));
  }
  const absences=normalise(input,span).map(row=>({...row,observers:observersFor(view.rules,row)}));
  const groups=absences.map(absent=>scenarioLine(view,absent,base,baseline,teams,span));
  let shared:Window[]=[{start:span.start,end:span.end}];
  if (groups.length) for (const group of groups) shared=intersect(shared,group.line.shared);
  else for (const station of view.rules.stations) shared=intersect(shared,baseline.get(station.id)!);
  const line=lineOf(shared,view.rules.requiredDuration,span);
  const blockers=(line.best===null ? groups.flatMap(group=>group.blockers) : [])
    .slice()
    .sort((a,b)=>a.start-b.start||lex(a.station,b.station)||lex(a.group,b.group)||lex(a.reason,b.reason));
  return {
    request:view.asked,
    groups,
    line,
    blockers,
    sources:view.book.sources,
    loose:view.book.loose,
  };
}

export const absence=drill;
