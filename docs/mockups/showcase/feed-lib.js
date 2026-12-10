/* Helpers over window.ALBION_FEED (feed.js): battles with rosters, sides and kill feed, grouped into fights.
 * Load after data.js, feed.js and lib.js. Exposes window.FX. Everything is computed lazily and cached.
 *
 * Vocabulary
 *   battle  = one battleboard from the API
 *   fight   = battleboards of the same fight (rounds / split boards), grouped by time and shared players
 *   session = fights of the same evening (gap <= 40 min), see FX.sessions()
 *   side    = 'u' Weaklings, 'a' alliance (MASSA), 'f' unofficial friend (fought only our enemies),
 *             'e' enemy (exchanged kills with us or the alliance), 't' third party
 */
(() => {
  const F = window.ALBION_FEED;
  const SC = window.SC;
  if (!F) { console.error('feed.js not loaded'); return; }

  const OURS = new Set(['u', 'a']);
  const SIDE_LABEL = { u: 'Weaklings', a: 'Alleanza', f: 'Amici', e: 'Nemici', t: 'Terzi' };
  const SIDE_COLOR = { u: '#3987e5', a: '#9fc5f5', f: '#199e70', e: '#e66767', t: '#7c8195' };
  const ROLE_ORDER = ['tank', 'healer', 'support', 'dps', 'unknown'];

  const item = (i) => (i >= 0 ? F.items[i] : null);
  const pname = (p) => (F.players[p] ? F.players[p][0] : '?');
  const gname = (g) => (g >= 0 && F.guilds[g] ? F.guilds[g][0] || '(senza gilda)' : '(senza gilda)');
  const galliance = (g) => (g >= 0 && F.guilds[g] ? F.guilds[g][1] : '');

  const byId = new Map(F.battles.map((b) => [b.id, b]));

  /** Battle with resolved rows: {id, s, e, fame, kills, fight, guilds[], rows[], kills_[] , side(guildIdx)} */
  const cacheB = new Map();
  const battle = (id) => {
    if (cacheB.has(id)) return cacheB.get(id);
    const b = byId.get(id);
    if (!b) return null;
    const sideOfGuild = new Map(b.g.map((g) => [g[0], g[5]]));
    // g[6] is the guild's alliance tag in THIS battle (guilds change alliance during the month).
    const allianceHere = new Map(b.g.map((g) => [g[0], g[6] !== undefined ? g[6] : galliance(g[0])]));
    const guilds = b.g.map((g) => ({ g: g[0], name: gname(g[0]), alliance: allianceHere.get(g[0]), k: g[1], d: g[2], kf: g[3], n: g[4], side: g[5] }));
    const rows = b.r.map((r) => {
      const w = item(r[6]);
      const ri = SC.roleInfo(w);
      return {
        p: r[0], name: pname(r[0]), g: r[1], guild: gname(r[1]), alliance: allianceHere.has(r[1]) ? allianceHere.get(r[1]) : galliance(r[1]), side: sideOfGuild.get(r[1]) || 't',
        k: r[2], d: r[3], kf: r[4], ip: r[5] || null,
        w, oh: item(r[7]), hd: item(r[8]), ar: item(r[9]), sh: item(r[10]), cp: item(r[11]), mt: item(r[12]),
        dmg: r[13], heal: r[14], seen: r[15], role: w ? ri.role : 'unknown', kind: ri.kind, observed: !!w,
      };
    });
    const rowOf = new Map(rows.map((r) => [r.p, r]));
    const sideOfPlayer = (p) => (rowOf.get(p) ? rowOf.get(p).side : 't');
    const kills = b.x.map((x) => {
      const top = rowOf.get(x[6]);
      return {
        t: b.s + x[0], sec: x[0], killer: x[1], victim: x[2], fame: x[3], kip: x[4] || null, vip: x[5] || null,
        top: x[6], topShare: x[7], parts: x[8].map(([p, dmg, heal]) => ({ p, name: pname(p), dmg, heal, side: sideOfPlayer(p) })),
        group: x[9], vw: item(x[10]), kw: item(x[11]),
        topW: top ? top.w : item(x[11]),
        killerName: pname(x[1]), victimName: pname(x[2]), topName: pname(x[6]),
        killerSide: sideOfPlayer(x[1]), victimSide: sideOfPlayer(x[2]), topSide: sideOfPlayer(x[6]),
        vRole: SC.role(item(x[10])), topRole: SC.role(top ? top.w : item(x[11])),
      };
    });
    const out = { id: b.id, s: b.s, e: b.e, fame: b.fame, kills: b.kills, fight: b.fight, guilds, rows, kills_: kills, rowOf };
    cacheB.set(id, out);
    return out;
  };

  /** Totals for one side group ('ours' = u+a, or a single side letter) inside a list of rows/kills. */
  const sideTotals = (rows, kills, test) => {
    const rs = rows.filter((r) => test(r.side));
    const roles = Object.fromEntries(ROLE_ORDER.map((k) => [k, 0]));
    rs.forEach((r) => { roles[r.role] += 1; });
    const ips = rs.map((r) => r.ip).filter(Boolean);
    return {
      n: rs.length, roles, ip: ips.length ? SC.avg(ips) : null,
      k: kills.filter((x) => test(x.killerSide) && !test(x.victimSide)).length,
      d: kills.filter((x) => test(x.victimSide) && !test(x.killerSide)).length,
      kf: SC.sum(kills.filter((x) => test(x.killerSide) && !test(x.victimSide)), (x) => x.fame),
      df: SC.sum(kills.filter((x) => test(x.victimSide) && !test(x.killerSide)), (x) => x.fame),
      dmg: SC.sum(rs, (r) => r.dmg), heal: SC.sum(rs, (r) => r.heal),
    };
  };
  const isOurs = (s) => OURS.has(s);

  /** Fight = merged battleboards. rows are deduplicated by player (kills/deaths summed, gear from the most observed board). */
  const cacheF = new Map();
  const fightIndex = new Map(F.fights.map((f) => [f.id, f]));
  const fight = (id) => {
    if (cacheF.has(id)) return cacheF.get(id);
    const f = fightIndex.get(id);
    if (!f) return null;
    const boards = f.b.map(battle).filter(Boolean).sort((a, b) => a.s - b.s);
    const merged = new Map();
    boards.forEach((b) => b.rows.forEach((r) => {
      const m = merged.get(r.p);
      if (!m) { merged.set(r.p, { ...r, boards: 1 }); return; }
      m.k += r.k; m.d += r.d; m.kf += r.kf; m.dmg += r.dmg; m.heal += r.heal; m.boards += 1;
      if (r.observed && (!m.observed || r.seen > m.seen)) Object.assign(m, { w: r.w, oh: r.oh, hd: r.hd, ar: r.ar, sh: r.sh, cp: r.cp, mt: r.mt, role: r.role, kind: r.kind, observed: true, seen: r.seen });
      if (r.ip && !m.ip) m.ip = r.ip;
      if (m.side === 't' && r.side !== 't') m.side = r.side;
    }));
    const rows = [...merged.values()];
    // A board row may lack gear the player showed on another board of the same fight: resolve the real
    // killer's weapon/role (and sides) from the merged rows.
    const kills = boards.flatMap((b) => b.kills_).sort((a, b) => a.t - b.t).map((x) => {
      const top = merged.get(x.top);
      if (!top) return x;
      const topW = top.w || x.topW;
      return { ...x, topW, topRole: SC.role(topW), topSide: top.side !== 't' ? top.side : x.topSide };
    });
    const us = sideTotals(rows, kills, (s) => s === 'u');
    const ours = sideTotals(rows, kills, isOurs);
    if (!kills.length) {
      // No kill feed downloaded for these boards: fall back to the battleboard guild totals (no death fame there).
      boards.forEach((b) => b.guilds.forEach((g) => {
        if (g.side === 'u') { us.k += g.k; us.d += g.d; us.kf += g.kf; }
        if (isOurs(g.side)) { ours.k += g.k; ours.d += g.d; ours.kf += g.kf; }
      }));
      ours.df = null; us.df = null;
    }
    const enemy = sideTotals(rows, kills, (s) => s === 'e');
    const friends = sideTotals(rows, kills, (s) => s === 'f');
    // Outcome from our side's point of view: kill fame balance first, kills as tie breaker.
    const bal = ours.df === null ? ours.k - ours.d : ours.kf - ours.df;
    const outcome = !ours.n ? 'none' : (ours.k + ours.d === 0 ? 'none' : (bal > 0 || (bal === 0 && ours.k > ours.d) ? 'win' : (bal < 0 || ours.d > ours.k ? 'loss' : 'draw')));
    const enemyGuilds = {};
    rows.filter((r) => r.side === 'e').forEach((r) => { enemyGuilds[r.guild] = (enemyGuilds[r.guild] || 0) + 1; });
    const out = {
      id: f.id, s: f.s, e: f.e, dur: f.e - f.s, boards, rounds: boards.length, rows, kills,
      us, ours, enemy, friends, outcome, balance: bal,
      players: rows.length, fame: SC.sum(boards, (b) => b.fame),
      enemyGuilds: Object.entries(enemyGuilds).sort((a, b) => b[1] - a[1]),
      mainEnemy: Object.entries(enemyGuilds).sort((a, b) => b[1] - a[1])[0]?.[0] || null,
      observedShare: rows.length ? rows.filter((r) => r.observed).length / rows.length : 0,
    };
    cacheF.set(id, out);
    return out;
  };

  /** All fights where at least `min` of our side ('u' only by default, or 'ua') took part, oldest first. */
  const fights = ({ min = 1, sides = 'u', withFeed = false } = {}) => F.fights
    .map((f) => fight(f.id))
    .filter((f) => f && (sides === 'u' ? f.us.n : f.ours.n) >= min && (!withFeed || f.kills.length));

  /** Fights of the same evening (gap <= 40 min between one fight's end and the next start). */
  const sessions = (list, gap = 40 * 60) => {
    const out = [];
    list.slice().sort((a, b) => a.s - b.s).forEach((f) => {
      const last = out[out.length - 1];
      if (last && f.s - last.e <= gap) { last.fights.push(f); last.e = Math.max(last.e, f.e); } else out.push({ s: f.s, e: f.e, fights: [f] });
    });
    return out;
  };

  /** Per-player records across a list of fights, for one side test (default: Weaklings). */
  const playerStats = (list, test = (s) => s === 'u') => {
    const P = new Map();
    list.forEach((f) => {
      f.rows.filter((r) => test(r.side)).forEach((r) => {
        let x = P.get(r.p);
        if (!x) { x = { p: r.p, name: r.name, guild: r.guild, fights: 0, wins: 0, losses: 0, k: 0, d: 0, kf: 0, dmg: 0, heal: 0, ips: [], weapons: {}, roles: {}, ids: [] }; P.set(r.p, x); }
        x.fights += 1; x.k += r.k; x.d += r.d; x.kf += r.kf; x.dmg += r.dmg; x.heal += r.heal; x.ids.push(f.id);
        if (f.outcome === 'win') x.wins += 1; else if (f.outcome === 'loss') x.losses += 1;
        if (r.ip) x.ips.push(r.ip);
        if (r.w) { const b = SC.base(r.w); x.weapons[b] = (x.weapons[b] || 0) + 1; x.roles[r.role] = (x.roles[r.role] || 0) + 1; }
      });
    });
    return [...P.values()].map((x) => ({ ...x, ip: x.ips.length ? SC.avg(x.ips) : null, kd: x.d ? x.k / x.d : x.k, wr: x.wins + x.losses ? (x.wins / (x.wins + x.losses)) * 100 : null,
      mainWeapon: SC.top(x.weapons, 1)[0]?.[0] || null, mainRole: SC.top(x.roles, 1)[0]?.[0] || null, survival: x.fights ? ((x.fights - Math.min(x.fights, x.d)) / x.fights) * 100 : null }))
      .sort((a, b) => b.fights - a.fights || b.kf - a.kf);
  };

  /** Comp of one side in a fight: role counts + weapon base counts (observed players only). */
  const comp = (f, test) => {
    const rs = f.rows.filter((r) => test(r.side));
    const roles = Object.fromEntries(ROLE_ORDER.map((k) => [k, 0]));
    const weapons = {};
    rs.forEach((r) => { roles[r.role] += 1; if (r.w) { const b = SC.base(r.w); weapons[b] = (weapons[b] || 0) + 1; } });
    return { n: rs.length, observed: rs.filter((r) => r.observed).length, roles, weapons, rows: rs };
  };

  /** Weapon base -> sample full item id (for icons) seen anywhere in the feed. */
  const sampleItem = (() => { const m = {}; F.items.forEach((t) => { const b = SC.base(t); if (b && !m[b]) m[b] = t.split('|')[0]; }); return (b) => m[b] || null; })();
  const weaponName = (b) => (SC.D.weapons[b] ? SC.D.weapons[b].name : SC.itemName(sampleItem(b) || b));

  const OUTCOME_LABEL = { win: 'Vittoria', loss: 'Sconfitta', draw: 'Pari', none: '—' };
  const OUTCOME_TONE = { win: 'success', loss: 'error', draw: 'warning', none: 'neutral' };

  window.FX = {
    F, item, pname, gname, galliance, battle, fight, fights, sessions, playerStats, comp, sideTotals, isOurs,
    sampleItem, weaponName, ROLE_ORDER, SIDE_LABEL, SIDE_COLOR, OUTCOME_LABEL, OUTCOME_TONE,
  };
})();
