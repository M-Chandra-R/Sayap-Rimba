import fs from 'node:fs';
import path from 'node:path';

// All-time stats per player name, kept in a JSON file (a Docker volume in production)
export class Leaderboard {
  constructor(dir) {
    this.file = path.join(dir, 'leaderboard.json');
    this.stats = {};
    try {
      fs.mkdirSync(dir, { recursive: true });
      this.stats = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      this.stats = {};
    }
    this.saveTimer = null;
  }

  record(name, { kills = 0, damage = 0, win = false, deaths = 0 }) {
    const key = name.toLowerCase();
    const s = (this.stats[key] ??= { name, wins: 0, kills: 0, deaths: 0, games: 0, damage: 0 });
    s.name = name;
    s.games += 1;
    s.kills += kills;
    s.deaths += deaths;
    s.damage += Math.round(damage);
    if (win) s.wins += 1;
    this.save();
  }

  top(n = 10) {
    return Object.values(this.stats)
      .sort((a, b) => b.wins - a.wins || b.kills - a.kills || b.damage - a.damage)
      .slice(0, n);
  }

  save() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      fs.writeFile(this.file, JSON.stringify(this.stats, null, 1), (err) => {
        if (err) console.error('leaderboard save failed:', err.message);
      });
    }, 500);
  }
}
