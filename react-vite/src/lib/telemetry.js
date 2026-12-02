export const DEFAULT_WS_URL = 'ws://localhost:7071/vexrobotics.vexcode/device?id=47180';
export const STALE_AFTER_MS = 500;
const MAX_BUFFER = 32_768;

function number(value) {
  if (value === '' || value === null || value === undefined || typeof value === 'boolean') return null;
  const result = Number(value);
  return Number.isFinite(result) ? result : null;
}

function validPose(x, y, heading) {
  const xi = number(x), yi = number(y), hd = number(heading);
  if (xi === null || yi === null || hd === null) return null;
  if (Math.abs(xi) > 10_000 || Math.abs(yi) > 10_000 || hd < 0 || hd > 360) return null;
  return { x: xi, y: yi, heading: hd === 360 ? 0 : hd };
}

// A presentation-only rigid rotation: the native estimator and P1 wire values stay intact.
export function displayPose(x, y, heading, frame = 'native_y_cw') {
  const pose = validPose(x, y, heading);
  if (!pose) return null;
  if (frame === 'field_x_ccw') return pose;
  if (frame !== 'native_y_cw') return null;
  return { x: pose.y, y: -pose.x, heading: (360 - pose.heading) % 360 };
}

export function parseTelemetryLine(line) {
  const value = line.trim();
  if (!value) return { kind: 'empty' };
  if (value.startsWith('P1,')) {
    const parts = value.split(',');
    if (parts.length !== 4) return { kind: 'invalid', reason: 'P1 needs exactly three numeric fields' };
    const pose = displayPose(...parts.slice(1));
    return pose ? { kind: 'pose', pose, extra: { pose_valid: true, frame: 'field_x_ccw',
      native_x_in: Number(parts[1]), native_y_in: Number(parts[2]), native_heading_deg: Number(parts[3]) }, raw: value }
      : { kind: 'invalid', reason: 'Invalid pose values', raw: value };
  }
  if (!value.startsWith('{')) return { kind: 'log', message: value, raw: value };
  let data;
  try { data = JSON.parse(value); } catch { return { kind: 'invalid', reason: 'Invalid JSON', raw: value }; }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { kind: 'invalid', reason: 'Expected a JSON object', raw: value };
  if (data.type === 'telemetry' && data.schema !== 1) return { kind: 'invalid', reason: 'Unsupported telemetry schema', raw: value };
  if (data.type === 'telemetry' && !['field_x_ccw', 'native_y_cw'].includes(data.frame)) return { kind: 'invalid', reason: 'Missing or unsupported coordinate frame', raw: value };
  const frame = data.frame ?? 'native_y_cw';
  const hasPose = ['x_in', 'y_in', 'heading_deg'].every(k => Object.hasOwn(data, k));
  const pose = hasPose && data.pose_valid !== false ? displayPose(data.x_in, data.y_in, data.heading_deg, frame) : null;
  if (hasPose && !pose && data.pose_valid !== false) return { kind: 'invalid', reason: 'Invalid pose or coordinate frame', raw: value };
  const numericFields = ['battery_pct', 'battery_v', 'battery_a', 'battery_c', 'left_rpm', 'right_rpm', 'motor_temp_c',
    'pose_seq', 'receiver_time_ms', 'motor_refresh_ms', 'speed_ips', 'angular_dps', 'target_x', 'target_y', 'lookahead_x', 'lookahead_y', 'time_ms', 'seq', 'auton_slot',
    'native_x_in', 'native_y_in', 'native_heading_deg', 'odom_x_in', 'odom_y_in', 'sigma_x_in', 'sigma_y_in', 'sigma_heading_deg',
    'predictions', 'prediction_age_ms', 'correction_age_ms', 'wall_accepted', 'wall_rejected', 'configured_sensors',
    'connected_sensors', 'readable_sensors', 'used_sensors', 'stick_forward', 'stick_turn', 'imu_raw_deg', 'forward_in',
    'sideways_in', 'left_voltage_v', 'right_voltage_v', 'left_current_a', 'right_current_a', 'left_temperature_c',
    'right_temperature_c', 'left_position_in', 'right_position_in'];
  const extra = {};
  for (const key of numericFields) if (Object.hasOwn(data, key)) extra[key] = number(data[key]);
  for (const key of ['group', 'auton', 'phase', 'robot', 'localization_state', 'left_state', 'right_state', 'forward_state', 'sideways_state']) {
    if (typeof data[key] === 'string') extra[key] = data[key].slice(0, 80);
  }
  for (const key of ['pose_valid', 'ekf_enabled', 'using_ekf', 'inputs_valid', 'filter_valid', 'controller_connected', 'partial_motors', 'partial_sensors']) {
    if (typeof data[key] === 'boolean') extra[key] = data[key];
  }
  for (const key of ['sensors', 'motors']) {
    if (!Array.isArray(data[key])) continue;
    extra[key] = data[key].slice(0, key === 'sensors' ? 4 : 10).filter(v => v && typeof v === 'object').map(v => {
      const out = {};
      for (const k of ['slot', 'port', 'right_offset_in', 'forward_offset_in', 'distance_in', 'rpm', 'voltage_v', 'current_a', 'temperature_c', 'position_in']) {
        if (Object.hasOwn(v, k)) out[k] = number(v[k]);
      }
      for (const k of ['side', 'result', 'name', 'state']) if (typeof v[k] === 'string') out[k] = v[k].slice(0, 40);
      return out;
    });
  }
  if (data.partial_sensors === true && (!Array.isArray(extra.sensors) || extra.sensors.length !== 1 ||
      !Number.isInteger(extra.sensors[0].port) || extra.sensors[0].port < 1 || extra.sensors[0].port > 21)) {
    return { kind: 'invalid', reason: 'Invalid incremental sensor port', raw: value };
  }
  if (data.partial_sensors === true && Object.hasOwn(extra.sensors[0], 'slot') &&
      (!Number.isInteger(extra.sensors[0].slot) || extra.sensors[0].slot < 0 || extra.sensors[0].slot > 3)) {
    return { kind: 'invalid', reason: 'Invalid incremental sensor slot', raw: value };
  }
  if (data.partial_motors === true && (!Array.isArray(extra.motors) || extra.motors.length !== 1 ||
      !Number.isInteger(extra.motors[0].slot) || extra.motors[0].slot < 0 || extra.motors[0].slot > 9)) {
    return { kind: 'invalid', reason: 'Invalid incremental motor slot', raw: value };
  }
  if (frame === 'native_y_cw') {
    if (pose) Object.assign(extra, { native_x_in: Number(data.x_in), native_y_in: Number(data.y_in), native_heading_deg: Number(data.heading_deg) });
    for (const [x, y] of [['odom_x_in','odom_y_in'], ['target_x','target_y'], ['lookahead_x','lookahead_y']]) {
      if (Number.isFinite(extra[x]) && Number.isFinite(extra[y])) { const nx = extra[x]; extra[x] = extra[y]; extra[y] = -nx; }
    }
    if (Number.isFinite(extra.sigma_x_in) && Number.isFinite(extra.sigma_y_in)) {
      const sx = extra.sigma_x_in; extra.sigma_x_in = extra.sigma_y_in; extra.sigma_y_in = sx;
    }
  }
  if (pose) { extra.frame = 'field_x_ccw'; extra.pose_valid = true; }
  return pose || Object.keys(extra).length ? { kind: 'pose', pose, extra, raw: value } : { kind: 'log', message: value, raw: value };
}

// Mounts are robot-relative: forward along heading, right clockwise from heading.
export function sensorRay(pose, sensor, { active, usingEkf, now }) {
  const turn = { F: 0, R: -Math.PI/2, B: Math.PI, L: Math.PI/2 }[sensor.side];
  if (turn === undefined || ![pose.x,pose.y,pose.heading].every(Number.isFinite)) return null;
  const angle = pose.heading*Math.PI/180;
  const mounted = Number.isFinite(sensor.right_offset_in) && Number.isFinite(sensor.forward_offset_in);
  const forward = mounted ? sensor.forward_offset_in : 0;
  const right = mounted ? sensor.right_offset_in : 0;
  const x = pose.x + forward*Math.cos(angle) + right*Math.sin(angle);
  const y = pose.y + forward*Math.sin(angle) - right*Math.cos(angle);
  const dx = Math.cos(angle+turn), dy = Math.sin(angle+turn);
  const hits = [];
  for (const edge of [-72,72]) {
    if (Math.abs(dx)>1e-6) { const t=(edge-x)/dx; if(t>=0 && Math.abs(y+t*dy)<=72.001) hits.push(t); }
    if (Math.abs(dy)>1e-6) { const t=(edge-y)/dy; if(t>=0 && Math.abs(x+t*dx)<=72.001) hits.push(t); }
  }
  const predicted = hits.length ? Math.min(...hits) : null;
  const measured = Number.isFinite(sensor.distance_in) && sensor.distance_in>=0 && sensor.distance_in<=999.9 &&
    !['waiting','missing','no_object','invalid'].includes(sensor.result) ? sensor.distance_in : null;
  const distance = measured ?? predicted;
  if (!Number.isFinite(distance)) return null;
  const accepted = active && mounted && usingEkf !== false && sensor.result==='accepted' &&
    measured !== null && now-(sensor._receivedAt ?? 0)<750;
  return { x, y, endX:x+dx*distance, endY:y+dy*distance, measured, predicted, mounted, accepted,
    label:`P${sensor.port} ${sensor.side} ${measured===null?'no range':measured.toFixed(1)+' in'}` };
}

/** Buffer UART chunks: one WebSocket frame may contain partial or multiple lines. */
export function createLineDecoder(onLine) {
  let pending = '';
  return {
    push(text) {
      pending += text.replaceAll('\r\n', '\n').replaceAll('\r', '\n');
      if (pending.length > MAX_BUFFER && !pending.includes('\n')) {
        onLine('[discarded: missing newline, buffer exceeded 32 KB]');
        pending = '';
        return;
      }
      const lines = pending.split('\n');
      pending = lines.pop() ?? '';
      for (const line of lines) onLine(line);
    },
    reset() { pending = ''; },
    pendingLength() { return pending.length; },
  };
}

export function wrapHeading(delta) {
  return ((delta + 540) % 360) - 180;
}

export function isSafeLocalWebsocketUrl(input) {
  try {
    const url = new URL(input);
    return url.protocol === 'ws:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
      && url.pathname === '/vexrobotics.vexcode/device';
  } catch { return false; }
}

export function toCsv(points) {
  const header = 'timestamp_iso,mode,x_in,y_in,heading_deg,speed_ips,angular_dps,battery_pct,battery_v,left_rpm,right_rpm,motor_temp_c,auton,phase,frame,localization_state,using_ekf,odom_x_in,odom_y_in,sigma_x_in,sigma_y_in,sigma_heading_deg,prediction_age_ms,wall_accepted,wall_rejected,sensors,motors,seq,time_ms,group,pose_seq,receiver_time_ms';
  const fields = ['timestamp', 'mode', 'x', 'y', 'heading', 'speed', 'angular', 'battery_pct', 'battery_v', 'left_rpm', 'right_rpm', 'motor_temp_c', 'auton', 'phase', 'frame', 'localization_state', 'using_ekf', 'odom_x_in', 'odom_y_in', 'sigma_x_in', 'sigma_y_in', 'sigma_heading_deg', 'prediction_age_ms', 'wall_accepted', 'wall_rejected', 'sensors', 'motors', 'seq', 'time_ms', 'group', 'pose_seq', 'receiver_time_ms'];
  return [header, ...points.map(p => fields.map(k => {
    const v = p[k] ?? '';
    const text = k === 'timestamp' ? new Date(v).toISOString() : typeof v === 'object' ? JSON.stringify(v) : String(v);
    return `"${text.replaceAll('"', '""')}"`;
  }).join(','))].join('\n');
}
