(() => {
  "use strict";

  // 假伺服器（階段 6）：在瀏覽器裡模擬伺服器，介面透過同一組介面跟它溝通。
  // 之後換成真的連線時，只要做一個有相同方法的物件即可：
  //   getState()        → 目前的 RoomView
  //   send(action)      → 送出玩家操作（protocol.js 的 ACTIONS）
  //   subscribe(fn)     → 收到 { state, events } 時呼叫 fn；回傳取消訂閱的函式
  //   close()           → 離開時中斷
  //   simulate(name)    → 只有假伺服器有：DEV 面板用來模擬「別人」做的事

  const P = window.UnoProtocol;
  const { ACTIONS: A, EVENTS: E } = P;

  const MOCK_NAMES = ["阿藍", "綠茶", "小紅", "米米", "阿哲", "小夏", "大熊", "琪琪", "阿宏"];
  const MOCK_TOP_FACE = "num5_blue";
  const MOCK_HAND = ["num5_red", "num3_blue", "skip_blue", "plus2_yellow", "num7_green", "reverse_red", "wild", "wild_draw4", "num9_yellow"];
  const MOCK_HAND_COUNTS = [1, 6, 4, 8, 3, 5, 2, 9, 7];
  const MOCK_QUICK = ["快點出牌～", "好牌！", "手下留情…", "再來一局！", "GG"];
  const ITEM_START_COUNTS = { draw_ten: 1, mirror_shield: 2, rotation: 1, swap_hand: 1 };
  const DRAW_POOL = [
    ...P.COLORS.flatMap(color => [
      ...[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => `num${n}_${color}`),
      `skip_${color}`, `reverse_${color}`, `plus2_${color}`
    ]),
    "wild", "wild_draw4"
  ];
  const TURN_SECONDS = 15;
  const MIN_PLAYERS = 2;
  const WIN_SCORE = 500;

  const pick = list => list[Math.floor(Math.random() * list.length)];
  const clone = value => (value == null ? value : JSON.parse(JSON.stringify(value)));

  function create({ room, isHost, playerName }) {
    let seq = 0;
    const newId = prefix => `${prefix}${(seq += 1)}`;
    const listeners = new Set();
    let closed = false;

    const me = { id: "p_me", name: playerName || "派對玩家", isReady: false, connected: true, handCount: 0, saidUno: false };
    const s = {
      room: {
        code: room.code,
        name: room.name,
        visibility: room.visibility === "private" ? "private" : "public",
        maxPlayers: room.maxPlayers || 10,
        hostId: me.id,
        phase: "waiting",
        round: 0
      },
      players: [me],
      table: null,
      hand: [],
      items: { ...ITEM_START_COUNTS },
      results: null,
      nameCursor: 0,
      totals: {},
      wins: {}
    };

    function addBot(extra = {}) {
      const bot = {
        id: newId("p"),
        name: MOCK_NAMES[s.nameCursor % MOCK_NAMES.length],
        isReady: Math.random() < 0.6,
        connected: true,
        handCount: 0,
        saidUno: false,
        ...extra
      };
      s.nameCursor += 1;
      s.players.splice(s.players.length - 1, 0, bot); // 自己固定坐最後一位
      return bot;
    }

    if (!isHost) {
      const host = addBot({ name: room.host || "房主", isReady: true });
      s.room.hostId = host.id;
      const extra = Math.max(0, Math.min(room.players || 1, s.room.maxPlayers - 1) - 1);
      for (let i = 0; i < extra; i += 1) addBot();
    }

    // ---------- 規則小工具（假的，夠展示用） ----------
    const others = () => s.players.filter(player => player !== me);
    const find = id => s.players.find(player => player.id === id);
    const isMyTurn = () => s.room.phase === "playing" && s.table && s.table.turnPlayerId === me.id;

    function canPlay(face) {
      if (!s.table) return false;
      if (face.startsWith("wild")) return true;
      return P.cardColor(face) === s.table.currentColor || P.cardSymbol(face) === P.cardSymbol(s.table.topCard.face);
    }

    function advanceTurn(steps = 1) {
      const count = s.players.length;
      const index = Math.max(0, s.players.findIndex(player => player.id === s.table.turnPlayerId));
      const next = ((index + s.table.direction * steps) % count + count) % count;
      s.table.turnPlayerId = s.players[next].id;
      s.table.turnStartedAt = Date.now();
    }

    function nextPlayer() {
      const count = s.players.length;
      const index = s.players.findIndex(player => player.id === s.table.turnPlayerId);
      return s.players[((index + s.table.direction) % count + count) % count];
    }

    function drawFor(player, count, events) {
      s.table.drawPileCount = Math.max(0, s.table.drawPileCount - count);
      if (player === me) {
        const cards = [];
        for (let i = 0; i < count; i += 1) {
          const card = { id: newId("c"), face: pick(DRAW_POOL) };
          s.hand.push(card);
          cards.push({ id: card.id, face: card.face });
        }
        me.saidUno = false;
        events.push({ type: E.CARD_DRAWN, playerId: me.id, count, cards });
      } else {
        player.handCount += count;
        player.saidUno = false;
        events.push({ type: E.CARD_DRAWN, playerId: player.id, count });
      }
    }

    // 套用牌效果，回傳要前進幾位
    function applyCard(face, chosenColor, events) {
      s.table.topCard = { id: newId("c"), face };
      s.table.currentColor = P.cardColor(face) || chosenColor || pick(P.COLORS);
      const symbol = P.cardSymbol(face);
      if (symbol === "reverse" && s.players.length > 2) {
        s.table.direction *= -1;
        return 1;
      }
      if (symbol === "skip" || symbol === "reverse") return 2;
      if (symbol === "plus2" || symbol === "wild_draw4") {
        drawFor(nextPlayer(), symbol === "plus2" ? 2 : 4, events);
        return 2;
      }
      return 1;
    }

    function startRound() {
      s.room.phase = "playing";
      s.room.round += 1;
      s.results = null;
      s.hand = MOCK_HAND.map(face => ({ id: newId("c"), face }));
      others().forEach((player, index) => {
        player.handCount = MOCK_HAND_COUNTS[index % MOCK_HAND_COUNTS.length];
        player.saidUno = player.handCount === 1;
      });
      me.saidUno = false;
      s.table = {
        topCard: { id: newId("c"), face: MOCK_TOP_FACE },
        currentColor: P.cardColor(MOCK_TOP_FACE),
        direction: 1,
        turnPlayerId: me.id,
        turnSeconds: TURN_SECONDS,
        turnStartedAt: Date.now(),
        drawPileCount: 48
      };
    }

    function startGame() {
      if (s.players.length < MIN_PLAYERS) addBot({ isReady: true });
      s.room.round = 0;
      s.totals = {};
      s.wins = {};
      s.items = { ...ITEM_START_COUNTS };
      startRound();
      return [{ type: E.DEALT, round: s.room.round }];
    }

    function resetToWaiting() {
      s.room.phase = "waiting";
      s.room.round = 0;
      s.table = null;
      s.hand = [];
      s.results = null;
      s.players.forEach(player => { player.handCount = 0; player.saidUno = false; if (player !== me) player.isReady = Math.random() < 0.6; });
      me.isReady = false;
    }

    function finishRound(winnerId, forceKind) {
      const cardsLeft = player => (player === me ? s.hand.length : player.handCount);
      const winner = find(winnerId) || me;
      const losers = s.players.filter(player => player !== winner).sort((a, b) => cardsLeft(a) - cardsLeft(b));
      const gained = losers.reduce((sum, player) => sum + cardsLeft(player) * 10, 0) || 85;
      s.totals[winner.id] = (s.totals[winner.id] || 0) + gained;
      s.wins[winner.id] = (s.wins[winner.id] || 0) + 1;
      const kind = forceKind || ((s.totals[winner.id] || 0) >= WIN_SCORE ? "game" : "round");
      const ordered = kind === "game"
        ? [...s.players].sort((a, b) => (b === winner) - (a === winner) || (s.totals[b.id] || 0) - (s.totals[a.id] || 0))
        : [winner, ...losers];
      s.results = {
        kind,
        round: s.room.round,
        winnerId: winner.id,
        rows: ordered.map((player, index) => ({
          playerId: player.id,
          rank: index + 1,
          cardsLeft: player === winner ? 0 : cardsLeft(player),
          roundScore: player === winner ? gained : 0,
          totalScore: s.totals[player.id] || 0,
          wins: s.wins[player.id] || 0
        }))
      };
      s.room.phase = kind === "game" ? "gameEnd" : "roundEnd";
    }

    // ---------- 給介面的資料 ----------
    function view() {
      const myTurn = isMyTurn();
      return {
        version: P.VERSION,
        room: { ...s.room },
        meId: me.id,
        players: s.players.map(player => ({
          id: player.id,
          name: player.name,
          isReady: player.isReady,
          connected: player.connected,
          handCount: player === me ? s.hand.length : player.handCount,
          saidUno: player.saidUno
        })),
        table: clone(s.table),
        hand: s.hand.map(card => ({ id: card.id, face: card.face, playable: myTurn && canPlay(card.face) })),
        items: { ...s.items },
        results: clone(s.results)
      };
    }

    function emit(events = []) {
      if (closed) return;
      const message = { state: view(), events };
      window.setTimeout(() => {
        if (!closed) listeners.forEach(listener => listener(message));
      }, 0);
    }

    const fail = (code, message) => emit([{ type: E.ERROR, code, message }]);

    // ---------- 玩家操作 ----------
    function send(action) {
      if (closed || !action) return;
      const amHost = s.room.hostId === me.id;

      switch (action.type) {
        case A.JOIN:
          emit([{ type: E.NOTICE, text: "你已經在房間裡了" }]);
          break;
        case A.LEAVE:
          close();
          break;
        case A.READY:
          if (s.room.phase !== "waiting" || amHost) return;
          me.isReady = Boolean(action.ready);
          emit();
          break;
        case A.START:
          if (!amHost) return fail("not_host", "只有房主可以開始遊戲");
          if (s.room.phase !== "waiting") return;
          emit(startGame());
          break;
        case A.PLAY: {
          if (!isMyTurn()) return fail("not_your_turn", "還沒輪到你");
          const card = s.hand.find(entry => entry.id === action.cardId);
          if (!card || !canPlay(card.face)) return fail("not_playable", "這張牌現在不能出");
          if (card.face.startsWith("wild") && !P.COLORS.includes(action.chosenColor)) return fail("need_color", "萬用牌要先選顏色");
          s.hand = s.hand.filter(entry => entry !== card);
          if (s.hand.length !== 1) me.saidUno = false;
          const events = [{ type: E.CARD_PLAYED, playerId: me.id, card: { id: card.id, face: card.face }, chosenColor: action.chosenColor || null }];
          const steps = applyCard(card.face, action.chosenColor, events);
          if (!s.hand.length) finishRound(me.id); else advanceTurn(steps);
          emit(events);
          break;
        }
        case A.DRAW: {
          if (!isMyTurn()) return fail("not_your_turn", "還沒輪到你");
          const events = [];
          drawFor(me, 1, events);
          const drawn = s.hand[s.hand.length - 1];
          if (!canPlay(drawn.face)) {
            advanceTurn(1);
            events.push({ type: E.NOTICE, text: "抽到的牌不能出，換下一位" });
          }
          emit(events);
          break;
        }
        case A.UNO:
          if (s.room.phase !== "playing") return;
          me.saidUno = true;
          emit([{ type: E.UNO_CALLED, playerId: me.id }]);
          break;
        case A.USE_ITEM:
          if (!isMyTurn()) return fail("not_your_turn", "道具只能在輪到你時使用");
          if (!s.items[action.itemKey]) return fail("no_item", "這個道具已經用完了");
          s.items[action.itemKey] -= 1;
          emit([{ type: E.ITEM_USED, playerId: me.id, targetId: action.targetId || null, itemKey: action.itemKey }]);
          break;
        case A.CHAT:
          emit([{ type: E.CHAT, playerId: me.id, text: String(action.text || "").slice(0, 40) }]);
          break;
        case A.NEXT_ROUND:
          if (s.room.phase !== "roundEnd") return;
          startRound();
          emit([{ type: E.DEALT, round: s.room.round }]);
          break;
        case A.RESTART:
          if (!amHost) return fail("not_host", "只有房主可以再開一局");
          if (s.room.phase !== "gameEnd") return;
          resetToWaiting();
          emit();
          break;
        default:
          fail("unknown_action", `不認得的操作：${action.type}`);
      }
      return undefined;
    }

    // ---------- DEV：模擬其他人的行為 ----------
    function simulate(name) {
      if (closed) return;
      const playing = s.room.phase === "playing";
      const other = () => {
        const turnPlayer = s.table && find(s.table.turnPlayerId);
        return turnPlayer && turnPlayer !== me ? turnPlayer : others()[0];
      };

      if (name === "add") {
        if (s.players.length >= s.room.maxPlayers) return;
        const bot = addBot({ handCount: playing ? 7 : 0 });
        emit([{ type: E.PLAYER_JOINED, playerId: bot.id }]);
      } else if (name === "remove") {
        if (playing && s.players.length <= 2) return;
        const gone = [...others()].reverse().find(player => player.id !== s.room.hostId);
        if (!gone) return;
        if (s.table && s.table.turnPlayerId === gone.id) advanceTurn(1);
        s.players = s.players.filter(player => player !== gone);
        emit([{ type: E.PLAYER_LEFT, playerId: gone.id, name: gone.name }]);
      } else if (name === "host") {
        s.room.hostId = me.id;
        emit();
      } else if (name === "guest") {
        const target = others()[0] || addBot();
        s.room.hostId = target.id;
        emit();
      } else if (name === "phase") {
        if (s.room.phase === "waiting") emit(startGame());
        else { resetToWaiting(); emit(); }
      } else if (name === "turn" && playing) {
        advanceTurn(1);
        emit();
      } else if (name === "dir" && playing) {
        s.table.direction *= -1;
        emit();
      } else if (name === "myturn" && playing) {
        s.table.turnPlayerId = me.id;
        s.table.turnStartedAt = Date.now();
        emit();
      } else if (name === "redeal" && playing) {
        s.room.round -= 1;
        startRound();
        emit([{ type: E.DEALT, round: s.room.round }]);
      } else if (name === "oppplay" && playing) {
        const player = other();
        if (!player) return;
        const options = DRAW_POOL.filter(canPlay);
        const face = pick(options.length ? options : DRAW_POOL);
        const chosenColor = face.startsWith("wild") ? pick(P.COLORS) : null;
        s.table.turnPlayerId = player.id;
        player.handCount = Math.max(0, player.handCount - 1);
        const events = [{ type: E.CARD_PLAYED, playerId: player.id, card: { id: newId("c"), face }, chosenColor }];
        const steps = applyCard(face, chosenColor, events);
        if (player.handCount === 1) {
          player.saidUno = true;
          events.push({ type: E.UNO_CALLED, playerId: player.id });
        }
        if (!player.handCount) finishRound(player.id); else advanceTurn(steps);
        emit(events);
      } else if (name === "oppdraw" && playing) {
        const player = other();
        if (!player) return;
        const events = [];
        drawFor(player, 1, events);
        emit(events);
      } else if (name === "itemtip") {
        const from = others()[0];
        if (!from) return;
        const itemKey = pick(P.ITEM_KEYS);
        const needsTarget = itemKey === "draw_ten" || itemKey === "swap_hand";
        emit([{ type: E.ITEM_USED, playerId: from.id, targetId: needsTarget ? me.id : null, itemKey }]);
      } else if (name === "emote") {
        const from = others()[0];
        if (!from) return emit([{ type: E.NOTICE, text: "目前沒有其他玩家可以發話" }]);
        emit([{ type: E.CHAT, playerId: from.id, text: pick(MOCK_QUICK) }]);
      } else if (name === "transfer") {
        const fromId = s.room.hostId;
        const target = fromId === me.id ? (others()[0] || addBot()) : me;
        s.room.hostId = target.id;
        emit([{ type: E.HOST_CHANGED, fromId, toId: target.id }]);
      } else if (name === "offline") {
        const target = others()[0];
        if (!target) return emit([{ type: E.NOTICE, text: "目前沒有其他玩家可以模擬斷線" }]);
        target.connected = !target.connected;
        emit([{ type: E.CONNECTION, playerId: target.id, connected: target.connected }]);
      } else if (name === "round" || name === "final") {
        if (s.room.phase === "waiting") emit(startGame());
        finishRound(name === "final" ? me.id : (others()[0] || me).id, name === "final" ? "game" : "round");
        emit();
      }
      return undefined;
    }

    function subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }

    function close() {
      closed = true;
      listeners.clear();
    }

    return { getState: view, send, subscribe, simulate, close };
  }

  window.UnoMockServer = Object.freeze({ create });
})();
