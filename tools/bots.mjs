// Headless protocol test / filler bots: node tools/bots.mjs [count=2] [url=ws://localhost:7777/ws] [room=r1] [seconds=40]
// Bots hover in a circle, pick up nearby loot, and shoot the nearest other bird.
import WebSocket from 'ws';

const [count = 2, url = 'ws://localhost:7777/ws', room = 'r1', seconds = 40] = process.argv.slice(2);
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const bots = [];

for (let i = 0; i < Number(count); i++) {
  const ws = new WebSocket(url);
  const b = { i, ws, id: 0, pos: [0, 80, 0], others: new Map(), pickups: new Map(), phase: '', alive: false, ammo: 0, events: {} };
  bots.push(b);
  const send = (o) => ws.readyState === 1 && ws.send(JSON.stringify(o));
  ws.on('open', () => send({ t: 'hello', name: `Bot${i + 1}` }));
  ws.on('message', (data) => {
    const m = JSON.parse(data);
    b.events[m.t] = (b.events[m.t] ?? 0) + 1;
    switch (m.t) {
      case 'welcome': send({ t: 'join', id: room }); break;
      case 'joined':
        b.id = m.you;
        b.phase = m.phase;
        for (const p of m.pickups) b.pickups.set(p.id, p);
        log(`Bot${i + 1} joined ${m.room.name} as #${m.you}, phase ${m.phase}, ${m.players.length} players, ${m.pickups.length} pickups`);
        if (i === 0 && Number(count) > 1) setTimeout(() => send({ t: 'start' }), 1500);
        break;
      case 'spawn': b.pos = m.p; b.alive = true; break;
      case 'inv': b.ammo = m.ammo; b.inv = m; break;
      case 'phase':
        b.phase = m.phase;
        if (m.pickups) { b.pickups.clear(); for (const p of m.pickups) b.pickups.set(p.id, p); }
        if (i === 0) log(`phase -> ${m.phase}${m.winner !== undefined ? ` winner=${m.winner?.name ?? 'none'}` : ''}${m.results ? ` results=${JSON.stringify(m.results)}` : ''}`);
        break;
      case 'snap':
        for (const p of m.ps) if (p[0] !== b.id) b.others.set(p[0], p);
        break;
      case 'kill': if (i === 0) log(`KILL: ${m.kn || '-'} ${m.verb} ${m.vn} (alive ${m.alive})`); if (m.v === b.id) b.alive = false; break;
      case 'taken': b.pickups.delete(m.id); break;
      case 'loot': for (const p of m.add) b.pickups.set(p.id, p); break;
      default:
    }
  });
  ws.on('close', () => log(`Bot${i + 1} closed`));

  let t = Math.random() * 6;
  b.timer = setInterval(() => {
    if (!b.id || !b.alive) return;
    t += 0.05;
    const c = [b.pos[0] + Math.cos(t) * 0.6, b.pos[1], b.pos[2] + Math.sin(t) * 0.6];
    b.pos = c;
    send({ t: 's', p: c, y: t, pi: 0, r: 0, f: 16 });
    // pick up anything in reach
    for (const p of b.pickups.values()) {
      if (Math.hypot(p.x - c[0], p.y - c[1], p.z - c[2]) < 4) send({ t: 'pickup', id: p.id });
    }
    if (b.phase !== 'playing' || b.ammo < 1) return;
    // shoot the nearest living bird, with a little aim error
    let best = null;
    let bd = 1e9;
    for (const p of b.others.values()) {
      if (!(p[7] & 1)) continue;
      const d = Math.hypot(p[1] - c[0], p[2] - c[1], p[3] - c[2]);
      if (d < bd) { bd = d; best = p; }
    }
    if (!best || bd > 220) return;
    const d = [best[1] - c[0], best[2] - c[1], best[3] - c[2]].map((v) => v / bd + (Math.random() - 0.5) * 0.004);
    send({ t: 'fire', w: 'blaster', o: c, d: [d] });
  }, 1000 / 9);
}

// move the bots near each other once they spawn, so they can actually fight (clients own their position)
setInterval(() => {
  const alive = bots.filter((b) => b.alive);
  if (alive.length < 2) return;
  const a = alive[0].pos;
  alive.slice(1).forEach((b, k) => { b.pos = [a[0] + 25 + k * 5, a[1], a[2] + 10]; });
}, 3000);

setTimeout(() => {
  for (const b of bots) {
    log(`Bot${b.i + 1} msgs: ${JSON.stringify(b.events)}  ammo=${b.ammo} hp=${b.inv?.hp}`);
    clearInterval(b.timer);
    b.ws.close();
  }
  setTimeout(() => process.exit(0), 300);
}, Number(seconds) * 1000);
