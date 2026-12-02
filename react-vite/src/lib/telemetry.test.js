import test from 'node:test';
import assert from 'node:assert/strict';
import { createLineDecoder, parseTelemetryLine, wrapHeading, isSafeLocalWebsocketUrl, toCsv } from './telemetry.js';

test('P1 correctly parses pose', () => {
  assert.deepEqual(parseTelemetryLine('P1,24.0,-8.2,360\r').pose, { x: -8.2, y: -24, heading: 0 });
  assert.equal(parseTelemetryLine('P1,1,2,NaN').kind, 'invalid');
  assert.equal(parseTelemetryLine('P1,1,2,3,4').kind, 'invalid');
  assert.equal(parseTelemetryLine('P1,,2,3').kind, 'invalid');
});
test('JSON extended telemetry parses optional fields', () => {
  const parsed = parseTelemetryLine('{"type":"pose","x_in":-5,"y_in":14,"heading_deg":90,"battery_v":12.2,"phase":"retreat"}');
  assert.deepEqual(parsed.pose, { x: 14, y: 5, heading: 270 });
  assert.equal(parsed.extra.battery_v, 12.2);
  assert.equal(parsed.extra.phase, 'retreat');
});
test('buffers split and joined serial messages', () => {
  const lines = [];
  const decoder = createLineDecoder(line => lines.push(line));
  decoder.push('P1,0,1,9');
  decoder.push('0\nP1,2,3,40\n');
  assert.deepEqual(lines, ['P1,0,1,90', 'P1,2,3,40']);
});
test('heading normalization', () => assert.equal(wrapHeading(350), -10));
test('only local VEX WebSocket endpoints are accepted', () => {
  assert.equal(isSafeLocalWebsocketUrl('ws://localhost:7071/vexrobotics.vexcode/device?id=42'), true);
  assert.equal(isSafeLocalWebsocketUrl('wss://attacker.com/vexrobotics.vexcode/device'), false);
  assert.equal(isSafeLocalWebsocketUrl('ws://192.168.1.5:7071/vexrobotics.vexcode/device'), false);
});
test('CSV escapes quoted fields', () => assert.match(toCsv([{timestamp:0,mode:'live',x:1,y:2,heading:3,auton:'"test"'}]), /""test""/));
