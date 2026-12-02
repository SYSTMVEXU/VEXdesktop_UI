import React, { useCallback, useEffect, useRef, useState, useMemo } from 'react';
import { Activity, ArrowDownToLine, CirclePause, CirclePlay, CircleHelp, PlugZap, RotateCcw, X } from 'lucide-react';
import { DEFAULT_WS_URL, STALE_AFTER_MS, createLineDecoder, isSafeLocalWebsocketUrl,
  parseTelemetryLine, sensorRay, toCsv, wrapHeading } from './lib/telemetry.js';
const MAX_TRAIL = 2400;
const MAX_SAMPLES = 360;
const MAX_LOGS = 55;
const initialPose = { x: 0, y: 0, heading: 0 };
const n = (v, digits = 1) => Number.isFinite(v) ? v.toFixed(digits) : '—';
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const fmtTime = ms => new Date(ms).toLocaleTimeString([], { hour12: false });
const mapX = x => 22 + (x + 72) / 144 * 556;
const mapY = y => 22 + (72 - y) / 144 * 556;
const toPoint = (x,y) => `${mapX(x)},${mapY(y)}`;
const slowStatusFields = new Set([
  'battery_pct', 'battery_c', 'left_temperature_c', 'right_temperature_c', 'auton_slot',
]);

function mergeExtra(previous, incoming) {
  const now = Date.now();
  const seen = { ...previous._seen };
  const expires = { ...previous._expires };
  for (const key of Object.keys(incoming)) {
    seen[key] = now;
    const slow = incoming.group === 'robot_status' && slowStatusFields.has(key);
    expires[key] = now + (slow ? 12000 : 2000);
  }
  const merged = { ...previous, ...incoming, _seen: seen, _expires: expires };
  if (Array.isArray(incoming.motors)) {
    const next = incoming.partial_motors === true ? [...(previous.motors ?? [])] : [];
    incoming.motors.forEach((motor, index) => {
      const slot = incoming.partial_motors === true ? motor.slot : index;
      const old = next.findIndex((value,i) => (value.slot ?? i) === slot);
      const refresh = incoming.partial_motors === true ? (incoming.motor_refresh_ms ?? 1000) : 1000;
      const ttl = Math.min(60000,Math.max(2000,refresh*1.5));
      const value = { ...motor, slot, _receivedAt: now, _expiresAt: now+ttl };
      if (old >= 0) next[old] = value; else next.push(value);
    });
    merged.motors = next.sort((left,right) => left.slot-right.slot);
  }
  if (Array.isArray(incoming.sensors)) {
    const next = incoming.partial_sensors === true ? [...(previous.sensors ?? [])] : [];
    incoming.sensors.forEach(sensor => {
      const matches = value => Number.isInteger(sensor.slot)
        ? value.slot===sensor.slot || (!Number.isInteger(value.slot) && value.port===sensor.port)
        : value.port===sensor.port;
      const old = previous.sensors?.find(value=>matches(value) && value.port===sensor.port);
      const hasMount = Object.hasOwn(sensor,'right_offset_in') && Object.hasOwn(sensor,'forward_offset_in');
      const mount = hasMount ? {right_offset_in:sensor.right_offset_in,forward_offset_in:sensor.forward_offset_in,_mountAt:now}
        : {right_offset_in:old?.right_offset_in,forward_offset_in:old?.forward_offset_in,_mountAt:old?._mountAt};
      const value = {...sensor,...mount,_receivedAt:now};
      const index = next.findIndex(matches);
      if(index>=0) next[index]=value; else next.push(value);
    });
    merged.sensors = next.filter(sensor => !Number.isInteger(sensor.slot) ||
      !Number.isInteger(incoming.configured_sensors ?? previous.configured_sensors) ||
      sensor.slot < (incoming.configured_sensors ?? previous.configured_sensors));
  }
  if (!Array.isArray(incoming.sensors) && Number.isInteger(incoming.configured_sensors)) {
    merged.sensors = (previous.sensors ?? []).filter(sensor =>
      Number.isInteger(sensor.slot) ? sensor.slot < incoming.configured_sensors : incoming.configured_sensors !== 0);
  }
  return merged;
}
function freshExtra(data, now) {
  const fresh = Object.fromEntries(Object.entries(data).filter(([key]) => now < data._expires?.[key]));
  // Each motor has its own slower reporting cadence; other packets cannot refresh it.
  fresh.motors = (data.motors ?? []).filter(motor=>now<motor._expiresAt);
  if (fresh.sensors) fresh.sensors = fresh.sensors.filter(sensor=>now-sensor._receivedAt<2000).map(sensor=>
    now-(sensor._mountAt ?? 0)<2000 ? sensor : {...sensor,right_offset_in:undefined,forward_offset_in:undefined});
  return fresh;
}

function Reading({ label, value, unit = '', hint }) {
  return <div className="reading" title={hint}><span>{label}</span><strong>{value ?? '—'}<small>{unit}</small></strong></div>;
}
function Block({ title, eyebrow, children, className = '' }) {
  return <section className={`instrument ${className}`}><div className="instrument-title"><span>{eyebrow}</span><h2>{title}</h2></div>{children}</section>;
}
function MiniPlot({ points, field, title, unit = '', color = '#89b49e' }) {
  const values = points.slice(-100), finite = values.map(p=>p[field]).filter(Number.isFinite);
  const lo = finite.length ? Math.min(...finite) : 0, hi = finite.length ? Math.max(...finite) : 1;
  let path = '', open = false;
  values.forEach((p,i) => { if (!Number.isFinite(p[field])) { open = false; return; }
    path += `${open?' L':' M'}${i*300/Math.max(1,values.length-1)},${70-(p[field]-lo)/Math.max(1,hi-lo)*60}`; open=true; });
  return <div className="plot"><div><span>{title}</span><b>{n(values.at(-1)?.[field])} {unit}</b></div><svg viewBox="0 0 300 80" preserveAspectRatio="none" role="img" aria-label={title}><path d="M0 20H300 M0 45H300 M0 70H300" stroke="#3d4038" fill="none"/><path d={path} fill="none" stroke={color} strokeWidth="1.8"/></svg></div>;
}
const RobotField = React.memo(function RobotField({ pose, trail, optional, active, hasPose, showTrail, showOdom, showSigma, showSensors, now }) {
  const angle = pose.heading * Math.PI / 180;
  const corners = [[-9,-9],[9,-9],[9,9],[-9,9]].map(([x,y])=>toPoint(pose.x+x*Math.cos(angle)-y*Math.sin(angle),pose.y+x*Math.sin(angle)+y*Math.cos(angle))).join(' ');
  const goals = [[-24,48,'neutral'],[-48,24,'neutral'],[24,-48,'neutral'],[48,-24,'neutral'],[-24,-48,'red'],[-48,-24,'red'],[24,48,'blue'],[48,24,'blue'],[0,0,'neutral']];
  const pins = [[-48,-48],[-24,-24],[24,24],[48,48],[-24,0],[0,-24],[24,0],[0,24]];
  const rays = showSensors ? (optional.sensors ?? []).map(sensor=>sensorRay(pose,sensor,{active,usingEkf:optional.using_ekf,now})).filter(Boolean) : [];
  const odom = trail.filter(p=>Number.isFinite(p.ox)&&Number.isFinite(p.oy));
  return <svg className="field-svg" viewBox="0 0 600 600" role="img" aria-label="Override field, X right, Y up, zero heading toward positive X">
    <defs><pattern id="tiles" x="22" y="22" width="185.333" height="185.333" patternUnits="userSpaceOnUse"><rect width="185.333" height="185.333" fill="#252a32"/><path d="M0 0h92.667v92.667H0z M92.667 92.667h92.667v92.667H92.667z" fill="#20252d"/><path d="M0 0H185.333V185.333H0Z M92.667 0V185.333 M0 92.667H185.333" fill="none" stroke="#30343b" strokeWidth=".7"/></pattern><clipPath id="field-clip"><rect x="22" y="22" width="556" height="556"/></clipPath></defs>
    <rect x="18" y="18" width="564" height="564" fill="#d7d1bc"/>
    <rect x="22" y="22" width="556" height="556" fill="url(#tiles)"/>
    <g clipPath="url(#field-clip)">
      <g stroke="#d9d5c3" strokeWidth="3" fill="none"><path d={`M${toPoint(-24,0)} L${toPoint(0,24)} L${toPoint(24,0)} L${toPoint(0,-24)}Z`}/>{[-1,1].map(s=><g key={s}><path d={`M${toPoint(s*-60.75,s*-60.75)} L${toPoint(s*-12,s*-12)}`}/>{[-1,1].map(d=><path key={d} d={`M${toPoint(s*-60.75,s*(60.75+d*1.25))} L${toPoint(s*-12,s*(12+d*1.25))}`}/>)}</g>)}</g>
      {[-1,1].flatMap(x=>[-1,1].map(y=><polyline key={`${x}/${y}`} points={`${toPoint(x*60.75,y*72)} ${toPoint(x*60.75,y*47.5)} ${toPoint(x*72,y*47.5)}`} fill="none" stroke={x<0?'#be4541':'#4587be'} strokeWidth="3"/>))}
      {[-1,1].flatMap(s=>[-24,24].map(p=><g key={`${s}/${p}`}><circle cx={mapX(p)} cy={mapY(s*69)} r="6" stroke="#54606a" strokeWidth="3" fill="#1e242a"/><circle cx={mapX(s*69)} cy={mapY(p)} r="6" stroke="#54606a" strokeWidth="3" fill="#1e242a"/></g>))}
      {[-1,1].map(s=><g key={s}><path d={`M${toPoint(-12,s*72)} L${toPoint(12,s*72)}`} stroke="#d4bb47" strokeWidth="10" strokeLinecap="round"/><path d={`M${toPoint(s*72,-12)} L${toPoint(s*72,12)}`} stroke="#d4bb47" strokeWidth="10" strokeLinecap="round"/></g>)}
      {goals.map(([x,y,c],i)=><g key={i}><rect x={mapX(x)-8} y={mapY(y)-8} width="16" height="16" rx="3" fill={c==='red'?'#ba4039':c==='blue'?'#4089bf':'#1b2025'} stroke="#161c20"/><circle cx={mapX(x)} cy={mapY(y)} r="3.5" fill="#d1bd48"/></g>)}
      {pins.map(([x,y],i)=><circle key={i} cx={mapX(x)} cy={mapY(y)} r="5" fill={i===4||i===5?'#bd413c':i>5?'#4288c0':'#cfb942'} stroke="#232931" strokeWidth="1.5"/>)}
      {showTrail && trail.length>1 && <polyline points={trail.map(p=>toPoint(p.x,p.y)).join(' ')} fill="none" stroke="#42c9c0" strokeWidth="2.2"/>}
      {showOdom && odom.length>1 && <polyline points={odom.map(p=>toPoint(p.ox,p.oy)).join(' ')} fill="none" stroke="#bb957c" strokeWidth="1.5" opacity=".8"/>}
      {hasPose && Math.abs(pose.x)<=90 && Math.abs(pose.y)<=90 && <g opacity={active?1:.35}>
        {showSigma && Number.isFinite(optional.sigma_x_in) && Number.isFinite(optional.sigma_y_in) && <ellipse cx={mapX(pose.x)} cy={mapY(pose.y)} rx={Math.min(556,Math.max(0,optional.sigma_x_in)*2*556/144)} ry={Math.min(556,Math.max(0,optional.sigma_y_in)*2*556/144)} fill="#d4bb4720" stroke="#d4bb47" strokeDasharray="3 4"/>}
        {Number.isFinite(optional.odom_x_in)&&Number.isFinite(optional.odom_y_in)&&<rect x={mapX(optional.odom_x_in)-5} y={mapY(optional.odom_y_in)-5} width="10" height="10" fill="none" stroke="#bb957c"/>}
        {rays.map((ray,i)=><g key={i} className="sensor-ray">
          <title>{`${ray.label} · ${ray.accepted?'accepted wall reading':'uncertain / unavailable'}${ray.mounted?'':' · center-origin fallback'}`}</title>
          <line x1={mapX(ray.x)} y1={mapY(ray.y)} x2={mapX(ray.endX)} y2={mapY(ray.endY)} stroke={ray.accepted?'#63d493':'#e2c356'} strokeWidth="1.8" strokeDasharray={ray.accepted?undefined:'5 4'}/>
          <circle cx={mapX(ray.x)} cy={mapY(ray.y)} r="2.4" fill={ray.accepted?'#63d493':'#e2c356'}/>
          {ray.measured!==null&&<circle cx={mapX(ray.endX)} cy={mapY(ray.endY)} r="3" fill="none" stroke={ray.accepted?'#63d493':'#e2c356'}/>}
          <text x={mapX((ray.x+ray.endX)/2)+5} y={mapY((ray.y+ray.endY)/2)-5} fill={ray.accepted?'#63d493':'#e2c356'}>{ray.label}</text>
        </g>)}
        <polygon points={corners} fill="#86bfa629" stroke="#a0c8ae" strokeWidth="1.7"/>
        <circle cx={mapX(pose.x)} cy={mapY(pose.y)} r="3" fill="#d8be49"/>
        <line x1={mapX(pose.x)} y1={mapY(pose.y)} x2={mapX(pose.x+Math.cos(angle)*16)} y2={mapY(pose.y+Math.sin(angle)*16)} stroke="#e8e1cb" strokeWidth="2.5"/>
      </g>}
    </g><text x="510" y="566" className="axis-text">+X / 0° →</text><text x="32" y="43" className="axis-text">+Y ↑</text>
  </svg>;
});

export default function App() {
  const [mode, setMode] = useState('demo');
  const [showTrail, setShowTrail] = useState(true);
  const [showOdom, setShowOdom] = useState(true);
  const [showSigma, setShowSigma] = useState(true);
  const [showSensors, setShowSensors] = useState(true);
  const [lastRaw, setLastRaw] = useState('');
  const [url, setUrl] = useState(DEFAULT_WS_URL);
  const [socketState, setSocketState] = useState('disconnected');
  const [socketError, setSocketError] = useState('');
  const [pose, setPose] = useState(initialPose);
  const [extra, setExtra] = useState({});
  const extraRef = useRef({});
  const [trail, setTrail] = useState([]);
  const [samples, setSamples] = useState([]);
  const [events, setEvents] = useState([]);
  const [recorded, setRecorded] = useState([]);
  const [recording, setRecording] = useState(true);
  const [packets, setPackets] = useState(0);
  const [invalid, setInvalid] = useState(0);
  const [totalDist, setTotalDist] = useState(0);
  const [lastPoseAt, setLastPoseAt] = useState(null);
  const [now, setNow] = useState(Date.now());
  const [showSetup, setShowSetup] = useState(false);
  const [showRaw, setShowRaw] = useState(false);
  const [sampleHz, setSampleHz] = useState(0);
  const [hasMessages, setHasMessages] = useState(false);
  const socketRef = useRef(null);
  const decoderRef = useRef(null);
  const prevRef = useRef(null);
  const lastRatesRef = useRef([]);
  const recordingRef = useRef(recording);
  const modeRef = useRef(mode);
  const processLineRef = useRef(null);

  useEffect(() => { recordingRef.current = recording; }, [recording]);
  useEffect(() => { modeRef.current = mode; }, [mode]);
  useEffect(() => { const t = setInterval(()=>setNow(Date.now()), 175); return ()=>clearInterval(t); }, []);

  const appendEvent = useCallback((type, message) => {
    setEvents(prev => [{ at: Date.now(), type, message }, ...prev].slice(0,MAX_LOGS));
  }, []);

  const acceptExtra = useCallback(optional => {
    const merged = mergeExtra(extraRef.current, optional);
    extraRef.current = merged;
    setExtra(merged);
    return merged;
  }, []);

  const ingest = useCallback((incomingPose, optional={})=>{
    const timestamp = Date.now();
    const previous = prevRef.current;
    const dt = previous ? (timestamp - previous.timestamp)/1000 : 0;
    const dx = previous ? incomingPose.x-previous.x : 0;
    const dy = previous ? incomingPose.y-previous.y : 0;
    const distance = Math.hypot(dx,dy);
    const speed = (dt > 0.005 && dt < 2) ? distance/dt : 0;
    const angular = (dt > 0.005 && dt < 2) ? wrapHeading(incomingPose.heading - previous.heading)/dt : 0;
    const metadata = freshExtra(acceptExtra(optional), timestamp);
    const sample = { ...metadata, timestamp, mode:modeRef.current, ...incomingPose, speed, angular };
    setPose(incomingPose);
    setTrail(prev=>[...prev, {x:incomingPose.x,y:incomingPose.y,ox:metadata.odom_x_in,oy:metadata.odom_y_in}].slice(-MAX_TRAIL));
    setSamples(prev=>[...prev, sample].slice(-MAX_SAMPLES));
    setPackets(p=>p+1);
    setLastPoseAt(timestamp);
    if (previous && dt < 2 && distance < 70) setTotalDist(d=>d+distance);
    if (recordingRef.current) setRecorded(prev=>[...prev,sample].slice(-25000));
    prevRef.current = {timestamp, ...incomingPose};
    lastRatesRef.current.push(timestamp);
    lastRatesRef.current = lastRatesRef.current.filter(t=>t>=timestamp-1000);
    setSampleHz(lastRatesRef.current.length);
  }, [acceptExtra]);

  const processLine = useCallback((line) => {
    const parsed = parseTelemetryLine(line);
    if (parsed.kind === 'empty') return;
    setHasMessages(true);
    setLastRaw(line.slice(0,8192));
    if (parsed.kind === 'invalid') {
      setInvalid(n=>n+1);
      appendEvent('warning', `${parsed.reason}: ${line.slice(0,100)}`);
    } else if (parsed.kind === 'pose') {
      if (parsed.pose) ingest(parsed.pose,parsed.extra);
      else acceptExtra(parsed.extra);
      if (parsed.raw && (parsed.raw.startsWith('{') || modeRef.current!=='live')) {
        setEvents(prev=>[{at:Date.now(), type:'packet', message:parsed.raw.slice(0,120)},...prev].slice(0,MAX_LOGS));
      }
    } else if (parsed.kind === 'log') appendEvent('log',parsed.message.slice(0,160));
  }, [ingest,appendEvent,acceptExtra]);
  processLineRef.current = processLine;

  const closeSocket = useCallback(()=>{
    const old=socketRef.current;
    socketRef.current=null;
    if (old) { old.onclose=null; old.onerror=null; old.onmessage=null; old.close(); }
  },[]);

  const clearSession = useCallback(()=>{
    setTrail([]); setSamples([]); setRecorded([]); setTotalDist(0);
    prevRef.current=null; lastRatesRef.current=[]; setSampleHz(0);setPackets(0);
    appendEvent('system','Session reset');
  },[appendEvent]);

  const startLive = useCallback(()=>{
    if (!isSafeLocalWebsocketUrl(url)) {
      setSocketError('Use ws://localhost:PORT/vexrobotics.vexcode/device (optional ?id=…).');
      setSocketState('error'); return;
    }
    closeSocket();
    modeRef.current='live';setMode('live');extraRef.current={};setExtra({});setHasMessages(false);setSocketError('');
    clearSession();setLastPoseAt(null);
    setSocketState('connecting');
    const decoder=createLineDecoder(line=>processLineRef.current?.(line));
    decoderRef.current=decoder;
    let ws;
    try { ws=new WebSocket(url); } catch (e) {setSocketError(String(e));setSocketState('error');return;}
    socketRef.current=ws;
    ws.binaryType='arraybuffer';
    const textDecoder = new TextDecoder();
    let receiveQueue = Promise.resolve();
    ws.onopen=()=>{ if (socketRef.current!==ws) return; setSocketState('connected');appendEvent('system','WebSocket connected. Waiting for P1/JSON telemetry lines.'); };
    ws.onmessage=(event)=>{
      // Serialize decoding: Blob.text() is asynchronous and can otherwise reorder chunks.
      receiveQueue = receiveQueue.then(async () => {
        if (socketRef.current!==ws) return;
        const chunk = typeof event.data === 'string'
          ? event.data
          : textDecoder.decode(event.data instanceof Blob ? await event.data.arrayBuffer() : event.data, { stream:true });
        decoder.push(chunk);
      }).catch(e=>appendEvent('warning', `Cannot decode frame: ${String(e)}`));
    };
    ws.onerror=()=>{ if (socketRef.current!==ws) return;setSocketError('WebSocket connection failed. Check VEX extension settings, device selection and endpoint health.');setSocketState('error'); };
    ws.onclose=(event)=>{if(socketRef.current!==ws)return;setSocketState('disconnected');appendEvent('warning',`WebSocket closed (${event.code}).`);};
  },[url,closeSocket,clearSession,appendEvent]);

  const startDemo = useCallback(()=>{
    closeSocket();modeRef.current='demo';setMode('demo');setSocketState('disconnected');setSocketError('');extraRef.current={};setExtra({});
    clearSession();setLastPoseAt(null);setHasMessages(false);appendEvent('system','Demo feed enabled; no real robot connected.');
  },[closeSocket,clearSession,appendEvent]);

  useEffect(()=>{
    if(mode!=='demo')return;
    const start=Date.now();
    const timer=setInterval(()=>{
      const t=(Date.now()-start)/1000;
      const a=t*.29;
      const x=39*Math.sin(a) + 11*Math.sin(2.3*a);
      const y=34*Math.sin(a*.76+1.2);
      const dx=39*.29*Math.cos(a)+11*2.3*.29*Math.cos(2.3*a);
      const dy=34*.76*.29*Math.cos(a*.76+1.2);
      let heading=(Math.atan2(dy,dx)*180/Math.PI+360)%360;
      ingest({x,y,heading},{frame:'field_x_ccw',pose_valid:true,ekf_enabled:true,using_ekf:true,inputs_valid:true,filter_valid:true,localization_state:'correcting',odom_x_in:x+1.1*Math.sin(t),odom_y_in:y+.7*Math.cos(t),sigma_x_in:.8,sigma_y_in:1.1,sigma_heading_deg:1.4,predictions:Math.floor(t*200),prediction_age_ms:3,correction_age_ms:24,wall_accepted:Math.floor(t*5),wall_rejected:Math.floor(t),configured_sensors:2,connected_sensors:2,readable_sensors:2,used_sensors:2,battery_a:1.7,battery_c:29,controller_connected:true,imu_raw_deg:-heading,forward_in:t*8,forward_state:'OK',sideways_state:'UNUSED',left_voltage_v:5.2,right_voltage_v:5.1,left_current_a:.8,right_current_a:.9,left_temperature_c:34,right_temperature_c:35,left_state:'OK',right_state:'OK',sensors:[{port:4,side:'B',distance_in:28+Math.sin(t)*3,right_offset_in:3,forward_offset_in:-7,result:'accepted'},{port:5,side:'R',distance_in:43+Math.cos(t)*3,right_offset_in:7,forward_offset_in:2,result:Math.sin(t*.5)>0?'accepted':'innovation'}],battery_pct:86,battery_v:12.4,left_rpm:112+55*Math.sin(t*.3),right_rpm:109+52*Math.cos(t*.34),motor_temp_c:34+2.8*Math.sin(t*.12),auton:'DEMO PATH',phase:'PATH FOLLOW',lookahead_x:clamp(x+dx*.9,-70,70),lookahead_y:clamp(y+dy*.9,-70,70)});
    },80);
    return ()=>clearInterval(timer);
  },[mode,ingest]);
  useEffect(()=>()=>closeSocket(),[closeSocket]);

  const fresh = lastPoseAt != null && (now-lastPoseAt < STALE_AFTER_MS) && extra.pose_valid !== false;
  const dataStatus = mode==='demo' ? 'DEMO STREAM' : socketState!=='connected' ? 'OFFLINE' : !lastPoseAt ? 'WAITING FOR DATA' : fresh ? 'TELEMETRY LIVE' : 'DATA STALE';
  const latest = samples.at(-1);
  const age = lastPoseAt === null ? null : Math.max(0,now-lastPoseAt);
  const exportCsv=()=>{
    if (!recorded.length) return;
    const blob=new Blob([toCsv(recorded)],{type:'text/csv;charset=utf-8'});
    const href=URL.createObjectURL(blob);const a=document.createElement('a');a.href=href;
    a.download=`ianlib-telemetry-${new Date().toISOString().replaceAll(':','-')}.csv`;
    a.click();setTimeout(()=>URL.revokeObjectURL(href),1000);
    appendEvent('system',`Exported ${recorded.length} telemetry samples.`);
  };

  const liveExtra = freshExtra(extra, now);
  const fieldReadings = useMemo(()=>({sensors:liveExtra.sensors,using_ekf:liveExtra.using_ekf,
    odom_x_in:liveExtra.odom_x_in,odom_y_in:liveExtra.odom_y_in,
    sigma_x_in:liveExtra.sigma_x_in,sigma_y_in:liveExtra.sigma_y_in}),
    [extra.sensors,extra.using_ekf,extra.odom_x_in,extra.odom_y_in,extra.sigma_x_in,extra.sigma_y_in,now]);
  const hasPose = lastPoseAt !== null;
  const showMotorTravel = liveExtra.motors?.some(motor => Object.hasOwn(motor, 'position_in'));
  const charge = Number.isFinite(liveExtra.battery_pct) ? liveExtra.battery_pct<=20?'LOW CHARGE':liveExtra.battery_c>=55?'HOT':'CHARGE OK' : 'UNAVAILABLE';
  const difference = Number.isFinite(liveExtra.odom_x_in)&&Number.isFinite(liveExtra.odom_y_in)&&hasPose ? Math.hypot(pose.x-liveExtra.odom_x_in,pose.y-liveExtra.odom_y_in) : null;
  return <div className="workspace">
    <header className="topbar"><div className="wordmark"><Activity size={20}/><strong>IanLib</strong><span>/ TELEMETRY LAB</span></div><div className={`feed-state ${fresh?'fresh':''}`}><i/>{dataStatus}</div><div className="toolbar"><button onClick={()=>setShowSetup(true)}><CircleHelp size={14}/> Setup</button><button onClick={exportCsv} disabled={!recorded.length}><ArrowDownToLine size={14}/> Export CSV</button></div></header>
    <div className="dashboard-layout">
      <aside className="control-column">
        <Block title="Data source" eyebrow="01 / INPUT"><div className="segmented"><button className={mode==='demo'?'selected':''} onClick={startDemo}>Demo</button><button className={mode==='live'?'selected':''} onClick={()=>{modeRef.current='live';setMode('live');closeSocket();setSocketState('disconnected');setSocketError('');setLastPoseAt(null);extraRef.current={};setExtra({});setLastRaw('');clearSession();}}>Live robot</button></div><p className="note">{mode==='demo'?'SIMULATED readings · no hardware connected':'Read-only VEX extension User-port stream'}</p><label className="input-label" htmlFor="ws-url">WEBSOCKET ENDPOINT</label><input id="ws-url" spellCheck={false} value={url} onChange={e=>setUrl(e.target.value)} placeholder={DEFAULT_WS_URL}/><div className="button-row"><button className="primary" onClick={startLive} disabled={socketState==='connecting'}><PlugZap size={14}/>{socketState==='connected'?'Reconnect':'Connect'}</button><button onClick={()=>{closeSocket();setSocketState('disconnected');setLastPoseAt(null);appendEvent('system','Connection manually closed.');}} disabled={socketState==='disconnected'}>Disconnect</button></div>{socketError&&<p className="error">{socketError}</p>}{mode==='live'&&socketState==='connected'&&!fresh&&<p className="warning">{!hasMessages?'Waiting for User-port lines.':'Pose is stale or unavailable. Last received values are retained for inspection.'}</p>}<Reading label="Socket" value={socketState}/><Reading label="Update rate" value={fresh?sampleHz:'—'} unit=" Hz"/><Reading label="Last pose" value={age===null?'—':n(age,0)} unit=" ms ago"/><Reading label="Malformed records" value={invalid}/></Block>
        <Block title="Field layers" eyebrow="02 / DISPLAY"><label className="check"><input type="checkbox" checked={showTrail} onChange={e=>setShowTrail(e.target.checked)}/>Active pose trail</label><label className="check"><input type="checkbox" checked={showOdom} onChange={e=>setShowOdom(e.target.checked)}/>Raw odometry trail</label><label className="check"><input type="checkbox" checked={showSigma} onChange={e=>setShowSigma(e.target.checked)}/>±2σ axis uncertainty</label><label className="check"><input type="checkbox" checked={showSensors} onChange={e=>setShowSensors(e.target.checked)}/>Wall sensor rays</label><p className="note">0° → +X · 90° → +Y · counterclockwise<br/>144 × 144 in · origin at field center</p><div className="button-row"><button onClick={()=>setRecording(v=>!v)}>{recording?<CirclePause size={14}/>:<CirclePlay size={14}/>} {recording?'Pause CSV':'Resume CSV'}</button><button onClick={clearSession}><RotateCcw size={14}/>Clear</button></div></Block>
        <Block title="Power / drive" eyebrow="03 / HARDWARE"><div className={`charge-indicator ${charge==='CHARGE OK'?'good':''}`}>{charge}</div><Reading label="Battery charge" value={n(liveExtra.battery_pct,0)} unit=" %"/><Reading label="Battery voltage" value={n(liveExtra.battery_v,2)} unit=" V"/><Reading label="Battery current" value={n(liveExtra.battery_a,2)} unit=" A"/><Reading label="Battery temperature" value={n(liveExtra.battery_c)} unit=" °C"/><Reading label="Voltage/current sample age" value={extra._seen?.battery_v?n(Math.max(0,now-extra._seen.battery_v)/1000):'—'} unit=" s"/><Reading label="Drive travel L / R" value={`${n(liveExtra.left_position_in)} / ${n(liveExtra.right_position_in)}`} unit=" in"/><Reading label="Drive RPM L / R" value={`${n(liveExtra.left_rpm,0)} / ${n(liveExtra.right_rpm,0)}`}/><Reading label="Drive volts L / R" value={`${n(liveExtra.left_voltage_v)} / ${n(liveExtra.right_voltage_v)}`} unit=" V"/><Reading label="Drive amps L / R" value={`${n(liveExtra.left_current_a)} / ${n(liveExtra.right_current_a)}`} unit=" A"/><Reading label="Max temp L / R" value={`${n(liveExtra.left_temperature_c)} / ${n(liveExtra.right_temperature_c)}`} unit=" °C"/><p className="note">Charge / thermal indicator uses reported readings, not a battery cell-health test. Unreported values show —.</p></Block>
      </aside>
      <main className="field-column"><div className="field-heading"><div><span className="eyebrow">OVERRIDE / 2026–27</span><h1>Localization workspace</h1></div><span className="chip">{mode==='demo'?'SIMULATION':'LIVE INPUT'}</span></div><section className="field-panel"><RobotField pose={pose} trail={trail} optional={fieldReadings} active={fresh} hasPose={hasPose} showTrail={showTrail} showOdom={showOdom} showSigma={showSigma} showSensors={showSensors} now={now}/><div className="hud"><span className="eyebrow">HUD / {mode==='demo'?'DEMO':fresh?'LIVE':'HOLD'}</span><div>pose <b>{hasPose?`${n(pose.x)}, ${n(pose.y)}, ${n(pose.heading)}°`:'awaiting pose'}</b></div><div>odom <b>{n(liveExtra.odom_x_in)}, {n(liveExtra.odom_y_in)}</b></div><div>source <b>{liveExtra.using_ekf===true?'EKF':liveExtra.using_ekf===false?'ODOM':'unreported'}</b></div><div>Δ odom <b>{n(difference,2)} in</b></div><div>speed <b>{n(latest?.speed)} in/s</b></div><div>σ XY <b>{n(liveExtra.sigma_x_in,2)} / {n(liveExtra.sigma_y_in,2)} in</b></div></div><div className="field-caption"><span><i className="key active"/> active pose</span><span><i className="key odom"/> raw odometry</span><span><i className="key sigma"/> 2σ axes</span><span className="ray-good">● accepted wall</span><span className="ray-unsure">┄ unsure / no range</span><span>approximate field reference</span></div></section><div className="plots"><MiniPlot points={samples} field="speed" title="Arrival-derived speed" unit="in/s"/><MiniPlot points={samples} field="heading" title="Display heading" unit="°" color="#c7b25b"/></div><div className="sample-strip"><span>{packets} pose records</span><span>{n(totalDist)} in session travel</span><span>{recorded.length} captured</span></div>
        <Block title="Serial / event inspector" eyebrow="06 / RAW INPUT"><div className="button-row"><button onClick={()=>setShowRaw(v=>!v)}>{showRaw?'Hide raw record':'Inspect latest raw record'}</button><span className="note">P1 + schema-1 JSON · newline framing</span></div>{showRaw&&<pre className="raw-record">{lastRaw||'No serial records received. Demo data is generated in the browser.'}</pre>}<div className="event-list">{events.slice(0,6).map((event,i)=><div className="event" key={`${event.at}-${i}`}><time>{fmtTime(event.at)}</time><span>{event.type}</span><p>{event.message}</p></div>)}</div></Block>
      </main>
      <aside className="inspector-column">
        <Block title="Pose / EKF" eyebrow="04 / ESTIMATOR"><div className="pose-pair"><div><span>X / in</span><strong>{hasPose?n(pose.x):'—'}</strong></div><div><span>Y / in</span><strong>{hasPose?n(pose.y):'—'}</strong></div></div><div className="heading-number">{hasPose?n(pose.heading):'—'}<small>°</small><span>0° = +X · CCW</span></div><Reading label="Filter state" value={liveExtra.localization_state}/><Reading label="EKF enabled" value={liveExtra.ekf_enabled===undefined?'—':liveExtra.ekf_enabled?'YES':'NO'}/><Reading label="Pose source" value={liveExtra.using_ekf===undefined?'—':liveExtra.using_ekf?'EKF':'ODOM'}/><Reading label="Inputs / filter valid" value={`${liveExtra.inputs_valid??'—'} / ${liveExtra.filter_valid??'—'}`}/><Reading label="σ X / Y" value={`${n(liveExtra.sigma_x_in,2)} / ${n(liveExtra.sigma_y_in,2)}`} unit=" in"/><Reading label="σ heading" value={n(liveExtra.sigma_heading_deg,2)} unit=" °"/>{Number.isFinite(liveExtra.predictions) && <Reading label="Predictions" value={n(liveExtra.predictions,0)}/>}<Reading label="Pose seq" value={n(liveExtra.pose_seq,0)}/><Reading label="Packet / report seq" value={n(liveExtra.seq,0)}/><Reading label="Robot sample uptime" value={Number.isFinite(liveExtra.time_ms)?n(liveExtra.time_ms/1000):'—'} unit=" s"/><Reading label="Reported pred. age" value={n(liveExtra.prediction_age_ms,0)} unit=" ms"/><Reading label="Wall used / rejected" value={`${n(liveExtra.wall_accepted,0)} / ${n(liveExtra.wall_rejected,0)}`}/><Reading label="Reported wall age" value={n(liveExtra.correction_age_ms,0)} unit=" ms"/></Block>
        <Block title="Wall observations" eyebrow="05 / DISTANCE SENSORS"><Reading label="Connected / configured" value={`${n(liveExtra.connected_sensors,0)} / ${n(liveExtra.configured_sensors,0)}`}/><Reading label="Readable / used" value={`${n(liveExtra.readable_sensors,0)} / ${n(liveExtra.used_sensors,0)}`}/>{liveExtra.sensors?.length?liveExtra.sensors.map((sensor,i)=><div className="sensor-card" key={i}><div><b>P{sensor.port??'—'} / {sensor.side??'—'}</b><strong>{n(sensor.distance_in,2)} <small>in</small></strong></div><span className={sensor.result==='accepted'?'good':'warning'}>{sensor.result}</span></div>):<p className="note">No wall readings reported. Waiting for wall diagnostic groups.</p>}</Block>
        <Block title="Robot inputs" eyebrow="07 / DEBUG"><Reading label="SDK phase" value={liveExtra.phase}/><Reading label="Auton slot" value={n(liveExtra.auton_slot,0)}/><Reading label="Controller" value={liveExtra.controller_connected===undefined?'—':liveExtra.controller_connected?'CONNECTED':'MISSING'}/><Reading label="Sticks forward / turn" value={`${n(liveExtra.stick_forward,0)} / ${n(liveExtra.stick_turn,0)}`}/><Reading label="Forward tracker" value={n(liveExtra.forward_in,2)} unit=" in"/><Reading label="Sideways tracker" value={n(liveExtra.sideways_in,2)} unit=" in"/><Reading label="Tracker states F / S" value={`${liveExtra.forward_state??'—'} / ${liveExtra.sideways_state??'—'}`}/><Reading label="IMU raw (native)" value={n(liveExtra.imu_raw_deg,2)} unit=" °"/><Reading label="Native X / Y" value={`${n(liveExtra.native_x_in)} / ${n(liveExtra.native_y_in)}`}/><Reading label="Native heading (CW)" value={n(liveExtra.native_heading_deg)} unit=" °"/><p className="note">Raw IMU and native values keep the estimator convention. Other displayed coordinates are +X/CCW. Live diagnostics expire after 2 s, slow status after 12 s, and motors after their reporting window.</p></Block>
      </aside>
    </div>
    <section className="motor-section"><Block title="Named drive motors" eyebrow="08 / DEVICE REGISTRY"><div className="table-scroll"><table><thead><tr><th>Motor</th><th>Port</th><th>State</th><th>RPM</th><th>Volts</th><th>Amps</th><th>Temp °C</th>{showMotorTravel && <th>Encoder in</th>}<th>Age s</th></tr></thead><tbody>{liveExtra.motors?.map((motor,i)=><tr key={i}><td>{motor.name}</td><td>{motor.port}</td><td>{motor.state}</td><td>{n(motor.rpm,0)}</td><td>{n(motor.voltage_v,2)}</td><td>{n(motor.current_a,2)}</td><td>{n(motor.temperature_c)}</td>{showMotorTravel && <td>{n(motor.position_in,2)}</td>}<td>{n(Math.max(0,now-motor._receivedAt)/1000)}</td></tr>)}</tbody></table>{!liveExtra.motors?.length&&<p className="note">No per-motor records received. No values are inferred from pose packets.</p>}</div></Block></section>
    <footer>IanLib / read-only telemetry · {mode==='demo'?'All demo readings are simulated.':'No commands are sent to the robot.'} · Speed and travel are browser-arrival estimates.</footer>
    {showSetup&&<div className="modal-backdrop" onMouseDown={()=>setShowSetup(false)}><section className="modal" role="dialog" aria-modal="true" aria-label="Connection guide" onMouseDown={e=>e.stopPropagation()}><button className="modal-close" onClick={()=>setShowSetup(false)} aria-label="Close guide"><X size={18}/></button><span className="eyebrow">CONNECTION CHECKLIST</span><h2>VEX User port → WebSocket</h2><ol><li>Enable the VEX extension's WebSocket server and User Terminal. Keep the existing local endpoint shown in Data source.</li><li>Select the USB-connected Brain in VS Code and verify newline-terminated records in Interactive Terminal.</li><li>For the wireless route, download the updated sender and receiver; select the receiver over USB. Use matching compact radio settings on both Brains. Direct robot USB is also supported with IANLIB_CONSOLE_TELEMETRY=1.</li><li>The receiver converts compact pose and diagnostics to JSON lines. Older P1 senders require legacy receiver mode, with unreported metrics left unavailable.</li><li>Switch to Live robot and connect. Missing fields stay unavailable; no data is sent back.</li></ol><p>Display coordinates: x = native y, y = −native x, heading = wrap(−native heading). Tagged <code>field_x_ccw</code> JSON is already converted.</p><button className="primary" onClick={()=>setShowSetup(false)}>Back to workspace</button></section></div>}
  </div>;
}
