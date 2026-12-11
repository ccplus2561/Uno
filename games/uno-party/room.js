(() => {
  "use strict";

  // 房間／牌桌畫面（階段 6）
  // 資料流向：
  //   玩家操作 → dispatch(action) → transport.send(action)
  //   伺服器回應 → receive({ state, events }) → 播事件動畫 → render(state)
  // transport 目前是 mock-server.js 的假伺服器；資料格式見 protocol.js。

  const P = window.UnoProtocol;
  const { ACTIONS: A, UI_ACTIONS: UI, EVENTS: E } = P;

  const AVATAR_COLORS = ["red", "teal", "yellow", "green"];
  const COLOR_LABELS = { red: "紅", blue: "藍", yellow: "黃", green: "綠" };
  const COLOR_NAMES = { red: "紅色", blue: "藍色", yellow: "黃色", green: "綠色" };
  const KIND_LABELS = { skip: "跳過", reverse: "迴轉", plus2: "+2" };
  const MIN_PLAYERS_TO_START = 2;

  // 道具文字只是占位，之後依你的遊戲規則再改
  const ITEMS = [
    { key: "draw_ten", name: "抽十張", desc: "指定一位玩家，讓他抽 10 張牌。", needsTarget: true },
    { key: "mirror_shield", name: "鏡面護盾", desc: "擋下下一次的懲罰，並反彈給對方。", needsTarget: false },
    { key: "rotation", name: "輪轉", desc: "所有玩家把手牌傳給下一位。", needsTarget: false },
    { key: "swap_hand", name: "交換手牌", desc: "指定一位玩家，和他交換整副手牌。", needsTarget: true }
  ];
  const EMOJIS = ["😀", "😂", "😮", "😭", "😡", "👍", "👏", "🎉"];
  const QUICK_MESSAGES = ["快點出牌～", "好牌！", "手下留情…", "再來一局！", "GG"];

  const SHOW_DEV_PANEL = true; // 開發用假資料面板，正式上線時改成 false
  const DEV_LOCAL = ["color", "items"]; // DEV 面板中只開視窗、不經過伺服器的按鈕

  let screen = null;
  let state = null;        // 伺服器給的 RoomView（只讀，不在介面裡改）
  let ui = null;           // 只屬於這台裝置的畫面狀態
  let transport = null;
  let unsubscribe = null;
  let onLeave = null;
  let inbox = Promise.resolve();
  let audioObserver = null;
  let lastFocus = null;
  let overlayDismissible = true;
  let tipTimer = null;

  function createUiState() {
    return {
      selectedId: null,     // 選中的手牌
      pendingWildId: null,  // 等待選色的萬用牌
      busy: false,          // 動畫播放中
      dealing: false,       // 發牌動畫中（先不宣告輪到你）
      lastTurnKey: "",
      timerKey: "",
      resultsKey: "",
      justJoined: new Set(),
      bubbles: {}           // playerId → { text, timer }
    };
  }

  const sound = new Proxy({}, {
    get: (_, name) => (...args) => {
      try {
        const api = window.GameAudio;
        if (api && typeof api[name] === "function") return api[name](...args);
      } catch (error) { /* 音效失敗不影響畫面 */ }
      return undefined;
    }
  });

  // ---------- 動畫工具 ----------
  const mq = query => (window.matchMedia ? window.matchMedia(query) : { matches: false });
  const reducedMotionQuery = mq("(prefers-reduced-motion: reduce)");
  const compactHandQuery = mq("(max-width: 720px), (max-height: 560px) and (orientation: landscape)");
  const reduceMotion = () => reducedMotionQuery.matches;
  const wait = ms => new Promise(resolve => window.setTimeout(resolve, reduceMotion() ? 0 : ms));

  function flyCard(fromEl, toEl, face, options = {}) {
    const { delay = 0, duration = 420, fromRotate = 0, toRotate = 0 } = options;
    return new Promise(resolve => {
      if (!screen || !fromEl || !toEl || reduceMotion() || typeof toEl.animate !== "function") {
        resolve();
        return;
      }
      const from = fromEl.getBoundingClientRect();
      const to = toEl.getBoundingClientRect();
      const width = toEl.offsetWidth || to.width;
      const height = toEl.offsetHeight || to.height;
      if (!width || !height) {
        resolve();
        return;
      }
      const flyer = el("img", "fly-card");
      flyer.src = `assets/${face}.svg`;
      flyer.alt = "";
      flyer.setAttribute("aria-hidden", "true");
      Object.assign(flyer.style, {
        width: `${width}px`,
        height: `${height}px`,
        left: `${to.left + to.width / 2 - width / 2}px`,
        top: `${to.top + to.height / 2 - height / 2}px`
      });
      screen.appendChild(flyer);
      const dx = from.left + from.width / 2 - (to.left + to.width / 2);
      const dy = from.top + from.height / 2 - (to.top + to.height / 2);
      const scale = Math.max(0.2, Math.min(3, (fromEl.offsetWidth || from.width) / width));
      const done = () => { flyer.remove(); resolve(); };
      const animation = flyer.animate([
        { transform: `translate(${dx}px, ${dy}px) scale(${scale}) rotate(${fromRotate}deg)`, opacity: 0.85 },
        { transform: `translate(${dx * 0.35}px, ${dy * 0.35 - 30}px) scale(${(scale + 1) / 2 * 1.08}) rotate(${(fromRotate + toRotate) / 2}deg)`, opacity: 1, offset: 0.55 },
        { transform: `rotate(${toRotate}deg)`, opacity: 1 }
      ], { duration, delay, easing: "cubic-bezier(.22, .8, .3, 1)", fill: "backwards" });
      animation.onfinish = done;
      animation.oncancel = done;
    });
  }
  function pulseClass(node, className) {
    if (!node || reduceMotion()) return;
    node.classList.remove(className);
    void node.offsetWidth;
    node.classList.add(className);
    node.addEventListener("animationend", () => node.classList.remove(className), { once: true });
  }
  function setBusy(isBusy) {
    ui.busy = isBusy;
    screen.classList.toggle("is-animating", isBusy);
  }

  const cardRot = button => (button && !compactHandQuery.matches ? parseFloat(button.style.getPropertyValue("--rot")) || 0 : 0);
  const drawPileTop = () => screen.querySelector(".draw-pile img:last-child");
  const discardSlot = () => screen.querySelector("[data-room-discard]");
  const handButton = id => screen.querySelector(`.hand-card[data-card-id="${id}"]`);
  const seatAvatar = id => {
    const seat = Array.from(screen.querySelectorAll(".seat")).find(node => node.dataset.key === id);
    return seat ? seat.querySelector(".seat-avatar") : null;
  };

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  // ---------- 讀取狀態的小工具（只讀 state） ----------
  function cardLabel(face) {
    if (face === "wild") return "萬用牌";
    if (face === "wild_draw4") return "萬用 +4";
    const [kind, color] = face.split("_");
    const isNumber = kind.startsWith("num");
    return `${COLOR_NAMES[color]}${isNumber ? ` ${kind.slice(3)}` : KIND_LABELS[kind]}`;
  }

  function playCardSound(face) {
    const symbol = P.cardSymbol(face);
    if (symbol === "wild_draw4") sound.wildDraw4();
    else if (symbol === "wild") sound.wild();
    else if (symbol === "skip") sound.skip();
    else if (symbol === "reverse") sound.reverse();
    else if (symbol === "plus2") sound.plus2();
    else sound.play();
  }

  const playerById = id => state.players.find(player => player.id === id) || null;
  const getMe = () => playerById(state.meId);
  const isHost = () => state.room.hostId === state.meId;
  const inGame = () => state.room.phase !== "waiting";
  const isPlaying = () => state.room.phase === "playing" && Boolean(state.table);
  const isMyTurn = () => isPlaying() && state.table.turnPlayerId === state.meId;
  const nameOf = id => {
    const player = playerById(id);
    return player ? player.name : "";
  };
  const displayName = id => (id === state.meId ? "你" : nameOf(id) || "玩家");

  // 其他玩家，從自己的下一位開始依座位順序排
  function getOthers() {
    const index = state.players.findIndex(player => player.id === state.meId);
    return [...state.players.slice(index + 1), ...state.players.slice(0, index)];
  }

  function colorIndexOf(id) {
    if (id === state.meId) return 0;
    return getOthers().findIndex(player => player.id === id) + 1;
  }

  // ---------- 畫面骨架 ----------
  function buildScreen() {
    const root = el("section", "room-screen");
    root.id = "room-screen";
    root.hidden = true;
    root.setAttribute("aria-label", "遊戲房間");
    root.innerHTML = `
      <header class="room-topbar">
        <button class="room-leave" type="button" data-room-leave aria-label="離開房間"><span aria-hidden="true">←</span><span class="room-leave-text">離開</span></button>
        <div class="room-title">
          <h1 data-room-name></h1>
          <div class="room-meta"><span class="room-badge" data-room-visibility></span><span data-room-host></span></div>
        </div>
        <div class="room-code"><span class="room-code-label">房間代碼</span><strong data-room-code></strong><button class="room-copy" type="button" data-room-copy>複製</button></div>
        <div class="room-top-right">
          <span class="room-count-chip" aria-live="polite">♟ <span data-room-count></span></span>
          <button class="icon-button audio-toggle" type="button" data-room-audio aria-label="音效開關"><span class="audio-icon" aria-hidden="true">♫</span><span class="audio-label audio-label-room">音效開啟</span></button>
        </div>
      </header>

      <div class="room-table-wrap">
        <div class="room-table" data-room-table>
          <div class="table-felt" aria-hidden="true"></div>
          <div class="table-center">
            <div class="pile-row">
              <div class="pile"><div class="pile-slot draw-pile" aria-hidden="true"><img src="assets/card_back.svg" alt=""><img src="assets/card_back.svg" alt=""><img src="assets/card_back.svg" alt=""></div><span data-room-draw-label>牌堆</span></div>
              <div class="direction-ring" data-room-direction title="出牌方向" aria-label="出牌方向：順時針">↻</div>
              <div class="pile"><div class="pile-slot discard-slot" data-room-discard aria-hidden="true">✦<img class="discard-top" data-room-discard-img alt="" hidden></div><span>棄牌堆</span><span class="color-chip" data-room-color><i></i><span></span></span></div>
            </div>
            <div class="invite-card">
              <div class="table-status" role="status"><span data-room-status></span><span class="dots" aria-hidden="true"><span>.</span><span>.</span><span>.</span></span><small data-room-hint></small></div>
              <div class="invite-row">
                <span class="invite-label">房間代碼</span><strong class="invite-code" data-room-code-center></strong>
                <button class="invite-btn" type="button" data-room-copy>複製代碼</button>
                <button class="invite-btn is-share" type="button" data-room-share>分享連結</button>
              </div>
            </div>
          </div>
        </div>
        <div class="table-tools">
          <button class="tool-btn" type="button" data-tool="emote" aria-expanded="false" aria-label="表情與快速訊息"><span class="tool-icon" aria-hidden="true">😀</span><span class="tool-label">表情</span></button>
          <button class="tool-btn" type="button" data-tool="items" aria-label="道具"><span class="tool-icon" aria-hidden="true">🎁</span><span class="tool-label">道具</span><b class="tool-badge" data-room-item-total>5</b></button>
        </div>
        <div class="emote-pop" data-emote-pop hidden>
          <div class="emote-grid" data-emote-grid></div>
          <div class="quick-list" data-quick-list></div>
        </div>
      </div>

      <div class="room-hand" aria-label="你的手牌">
        <div class="hand-caption">遊戲開始後會在這裡發牌</div>
        <div class="hand-fan" data-room-hand></div>
      </div>

      <footer class="room-actions">
        <div class="waiting-actions" data-room-waiting>
          <button class="room-action is-start" type="button" data-room-start></button>
          <p class="start-hint" data-room-start-hint></p>
        </div>
        <div class="game-actions" data-room-game hidden>
          <div class="turn-timer" data-room-timer>
            <span class="turn-label" data-room-turn-label></span>
            <div class="timer-track" aria-hidden="true"><i class="timer-fill" data-room-timer-fill></i></div>
          </div>
          <div class="game-buttons">
            <button class="room-action" type="button" data-game-action="draw">抽牌</button>
            <button class="room-action is-play" type="button" data-game-action="play">出牌</button>
            <button class="room-action is-uno" type="button" data-game-action="uno">UNO!</button>
          </div>
        </div>
      </footer>

      <div class="turn-banner" data-turn-banner aria-hidden="true" hidden><span>輪到你了！</span></div>
      <div class="item-tip" data-item-tip role="status" hidden></div>
      <div class="room-notice" data-room-notice role="status" hidden></div>
      <div class="ov-backdrop" data-ov hidden>
        <section class="ov-card" data-ov-card role="dialog" aria-modal="true" tabindex="-1"></section>
      </div>
      <div class="dev-panel" data-dev-panel hidden>
        <button class="dev-toggle" type="button" data-dev-toggle aria-expanded="false">DEV</button>
        <div class="dev-body" data-dev-body hidden>
          <strong>假資料（僅開發用）</strong>
          <div class="dev-row">
            <button type="button" data-dev="add">＋ 玩家加入</button>
            <button type="button" data-dev="remove">－ 玩家離開</button>
          </div>
          <div class="dev-row">
            <button type="button" data-dev="host">我是房主</button>
            <button type="button" data-dev="guest">我不是房主</button>
          </div>
          <div class="dev-row">
            <button type="button" data-dev="phase" data-dev-phase>切換：對局中</button>
          </div>
          <div class="dev-row">
            <button type="button" data-dev="turn">下一位輪到</button>
            <button type="button" data-dev="dir">反轉方向</button>
          </div>
          <strong>階段 4 視窗</strong>
          <div class="dev-row">
            <button type="button" data-dev="color">選色視窗</button>
            <button type="button" data-dev="items">道具面板</button>
          </div>
          <div class="dev-row">
            <button type="button" data-dev="itemtip">道具提示</button>
            <button type="button" data-dev="emote">對方發話</button>
          </div>
          <div class="dev-row">
            <button type="button" data-dev="transfer">房主移交</button>
            <button type="button" data-dev="offline">斷線／重連</button>
          </div>
          <div class="dev-row">
            <button type="button" data-dev="round">回合結算</button>
            <button type="button" data-dev="final">遊戲結算</button>
          </div>
          <strong>階段 5 動畫</strong>
          <div class="dev-row">
            <button type="button" data-dev="redeal">重播發牌</button>
            <button type="button" data-dev="myturn">輪到你</button>
          </div>
          <div class="dev-row">
            <button type="button" data-dev="oppplay">對手出牌</button>
            <button type="button" data-dev="oppdraw">對手抽牌</button>
          </div>
        </div>
      </div>`;
    return root;
  }
  // ================================
  // render(state)：所有畫面更新都從這裡進來
  // ================================
  function render(next) {
    state = next;
    if (!state.hand.some(card => card.id === ui.selectedId && card.playable)) ui.selectedId = null;
    screen.dataset.phase = inGame() ? "playing" : "waiting";
    renderHeader();
    renderSeats();
    renderCenter();
    renderStatus();
    renderControls();
    renderHand();
    applyBubbles();
    renderDevPanel();
    renderResults();
    checkTurnChange();
  }

  function renderHeader() {
    const { room } = state;
    const isPrivate = room.visibility === "private";
    screen.querySelector("[data-room-name]").textContent = room.name;
    const badge = screen.querySelector("[data-room-visibility]");
    badge.textContent = isPrivate ? "🔒 私人房間" : "公開房間";
    badge.classList.toggle("is-private", isPrivate);
    screen.querySelector("[data-room-code]").textContent = room.code;
    screen.querySelector("[data-room-code-center]").textContent = room.code;
    screen.querySelector("[data-room-host]").textContent = `房主：${nameOf(room.hostId)}`;
    screen.querySelector("[data-room-count]").textContent = `${state.players.length} / ${room.maxPlayers}`;
    syncAudioLabel();
  }

  function createSeat(player, colorIndex, extraClass, meta = {}) {
    const seat = el("div", `seat ${extraClass || ""}`.trim());
    seat.dataset.color = AVATAR_COLORS[colorIndex % AVATAR_COLORS.length];
    seat.dataset.key = player ? player.id : "";
    const isMe = player && player.id === state.meId;
    const avatar = el("div", "seat-avatar");

    if (player) {
      if (ui.justJoined.has(player.id)) seat.classList.add("is-new");
      avatar.textContent = Array.from(player.name)[0] || "?";
      if (player.id === state.room.hostId) avatar.appendChild(el("span", "seat-crown", "♛"));
      if (isMe) seat.classList.add("is-me");
      seat.title = player.name;
    } else {
      avatar.textContent = "＋";
      seat.classList.add("is-empty");
    }

    if (player && meta.showCount) {
      const badge = el("div", "seat-count");
      badge.appendChild(el("span", "mini-card"));
      badge.appendChild(el("b", "", String(player.handCount)));
      badge.setAttribute("aria-label", `剩 ${player.handCount} 張牌`);
      avatar.appendChild(badge);
      if (player.handCount === 1) avatar.appendChild(el("span", "seat-uno", "UNO!"));
    }
    if (meta.isTurn) seat.classList.add("is-turn");
    if (player && !player.connected) {
      seat.classList.add("is-offline");
      avatar.appendChild(el("span", "seat-offline", "斷線中"));
    }

    seat.appendChild(avatar);
    seat.appendChild(el("div", "seat-name", player ? (isMe ? `${player.name}（你）` : player.name) : "等待玩家…"));
    if (player) {
      const info = player.id === state.room.hostId ? "房主" : (player.isReady ? "已準備" : "已加入");
      seat.appendChild(el("div", `seat-info${player.isReady ? " is-ready" : ""}`, info));
    }
    return seat;
  }

  function renderSeats() {
    const table = screen.querySelector("[data-room-table]");
    table.querySelectorAll(".seat").forEach(node => node.remove());
    const others = getOthers();
    const game = inGame();
    const turnId = isPlaying() ? state.table.turnPlayerId : null;
    const slots = game ? Math.max(1, others.length) : Math.max(1, state.room.maxPlayers - 1);

    // 其他座位：沿牌桌上半圈均分
    for (let i = 0; i < slots; i += 1) {
      const player = others[i] || null;
      if (game && !player) continue;
      const seat = createSeat(player, i + 1, "", { showCount: game, isTurn: player && player.id === turnId });
      const angle = slots === 1 ? 270 : 190 + i * (160 / (slots - 1));
      const rad = angle * Math.PI / 180;
      seat.style.left = `${50 + 44 * Math.cos(rad)}%`;
      seat.style.top = `${49 + 34 * Math.sin(rad)}%`;
      table.appendChild(seat);
    }
    table.appendChild(createSeat(getMe(), 0, "seat-me-slot", { isTurn: turnId === state.meId }));
    ui.justJoined.clear();
  }

  function renderCenter() {
    const { table } = state;
    const discard = screen.querySelector("[data-room-discard]");
    const discardImg = screen.querySelector("[data-room-discard-img]");
    const chip = screen.querySelector("[data-room-color]");
    const direction = screen.querySelector("[data-room-direction]");

    discardImg.hidden = !table;
    if (table) {
      discardImg.src = `assets/${table.topCard.face}.svg`;
      discard.dataset.color = table.currentColor;
      chip.dataset.color = table.currentColor;
      chip.querySelector("span").textContent = `目前顏色：${COLOR_LABELS[table.currentColor]}`;
    } else {
      delete discard.dataset.color;
    }

    const clockwise = !table || table.direction === 1;
    direction.textContent = clockwise ? "↻" : "↺";
    direction.setAttribute("aria-label", `出牌方向：${clockwise ? "順時針" : "逆時針"}`);
    direction.classList.toggle("is-ccw", !clockwise);
    screen.querySelector("[data-room-draw-label]").textContent = table ? `牌堆 ${table.drawPileCount}` : "牌堆";
  }

  function renderStatus() {
    const status = screen.querySelector("[data-room-status]");
    const hint = screen.querySelector("[data-room-hint]");
    const count = state.players.length;
    const max = state.room.maxPlayers;

    if (!inGame()) {
      status.textContent = count >= max ? "人數已滿" : "等待玩家加入";
      hint.textContent = `還差 ${Math.max(0, max - count)} 位玩家 ・ 目前 ${count} / ${max}`;
    } else if (isPlaying()) {
      const { table } = state;
      const clockwise = table.direction === 1;
      status.textContent = isMyTurn() ? "輪到你了！" : `輪到 ${nameOf(table.turnPlayerId)}`;
      hint.textContent = `${clockwise ? "順時針" : "逆時針"} ・ 牌堆剩 ${table.drawPileCount} 張`;
    } else {
      status.textContent = state.room.phase === "gameEnd" ? "遊戲結束" : "本回合結束";
      hint.textContent = "";
    }
  }

  function renderControls() {
    const game = inGame();
    screen.querySelector("[data-room-waiting]").hidden = game;
    screen.querySelector("[data-room-game]").hidden = !game;
    const itemTotal = Object.values(state.items).reduce((sum, count) => sum + count, 0);
    screen.querySelector("[data-room-item-total]").textContent = String(itemTotal);

    if (!game) {
      renderStartArea();
      ui.timerKey = "";
      window.clearTimeout(restartTimer.warn);
      return;
    }

    const myTurn = isMyTurn();
    const label = screen.querySelector("[data-room-turn-label]");
    if (isPlaying()) {
      label.textContent = myTurn ? "輪到你出牌！選一張發亮的牌" : `等待 ${nameOf(state.table.turnPlayerId)} 出牌…`;
      restartTimer(`${state.table.turnPlayerId}:${state.table.turnStartedAt}`);
    } else {
      label.textContent = "等待結算…";
    }
    label.classList.toggle("is-mine", myTurn);

    const selected = state.hand.some(card => card.id === ui.selectedId && card.playable);
    screen.querySelector(`[data-game-action="draw"]`).disabled = !myTurn || ui.busy;
    screen.querySelector(`[data-game-action="play"]`).disabled = !(myTurn && selected) || ui.busy;
    screen.querySelector(`[data-game-action="uno"]`).disabled = !isPlaying();
  }

  // 房主：開始遊戲；其他人：準備／取消準備
  function renderStartArea() {
    const button = screen.querySelector("[data-room-start]");
    const hint = screen.querySelector("[data-room-start-hint]");
    const count = state.players.length;
    const guests = state.players.filter(player => player.id !== state.room.hostId);
    const readyCount = guests.filter(player => player.isReady).length;

    if (isHost()) {
      const enough = count >= MIN_PLAYERS_TO_START;
      button.textContent = "開始遊戲";
      button.disabled = !enough;
      button.classList.toggle("is-ready", enough);
      hint.textContent = enough
        ? `已準備 ${readyCount} / ${guests.length} 位 ・ 人到齊了就可以開始！`
        : `至少需要 ${MIN_PLAYERS_TO_START} 位玩家才能開始`;
    } else {
      const ready = Boolean(getMe() && getMe().isReady);
      button.textContent = ready ? "取消準備" : "準備";
      button.disabled = false;
      button.classList.toggle("is-ready", !ready);
      hint.textContent = ready ? `已準備，等待房主「${nameOf(state.room.hostId)}」開始` : "按下準備，讓房主知道你好了";
    }
  }

  function restartTimer(key) {
    if (ui.timerKey === key) return;
    ui.timerKey = key;
    const seconds = state.table.turnSeconds;
    const elapsed = Math.max(0, (Date.now() - state.table.turnStartedAt) / 1000);
    const fill = screen.querySelector("[data-room-timer-fill]");
    fill.style.animation = "none";
    void fill.offsetWidth;
    fill.style.animation = "";
    fill.style.animationDuration = `${seconds}s`;
    fill.style.animationDelay = `${-Math.min(elapsed, seconds)}s`;
    window.clearTimeout(restartTimer.warn);
    if (isMyTurn()) {
      const warnIn = (seconds - 4 - elapsed) * 1000;
      if (warnIn > 0) {
        restartTimer.warn = window.setTimeout(() => {
          if (state && isMyTurn() && ui.timerKey === key) sound.timerWarn();
        }, warnIn);
      }
    }
  }

  function renderHand() {
    const hand = screen.querySelector("[data-room-hand]");
    hand.textContent = "";
    const game = inGame();
    const cards = state.hand;
    const mid = (cards.length - 1) / 2;
    const rotStep = Math.min(5, 36 / Math.max(1, cards.length - 1));
    const liftStep = 2 * Math.min(1, 7 / Math.max(1, cards.length));

    cards.forEach((card, index) => {
      const offset = index - mid;
      const playable = Boolean(card.playable);
      const button = el("button", "hand-card");
      button.type = "button";
      button.dataset.cardId = card.id;
      button.disabled = !playable;
      button.setAttribute("aria-label", cardLabel(card.face));
      button.classList.toggle("is-playable", playable);
      button.classList.toggle("is-dim", game && !playable);
      button.classList.toggle("is-selected", playable && ui.selectedId === card.id);
      button.style.setProperty("--rot", `${offset * rotStep}deg`);
      button.style.setProperty("--lift", `${offset * offset * liftStep}px`);
      if (!game) button.tabIndex = -1;
      const img = el("img");
      img.src = `assets/${card.face}.svg`;
      img.alt = "";
      button.appendChild(img);
      hand.appendChild(button);
    });
    layoutHand();
  }

  function layoutHand() {
    if (!screen) return;
    const hand = screen.querySelector("[data-room-hand]");
    const cards = hand.querySelectorAll(".hand-card");
    if (cards.length < 2) return;
    const width = cards[0].offsetWidth;
    if (!width) return;
    // 手機：固定重疊量，張數多就橫向捲動
    if (compactHandQuery.matches) {
      cards.forEach((card, index) => { card.style.marginLeft = index === 0 ? "0" : `${-width * 0.36}px`; });
      return;
    }
    const available = hand.clientWidth - 24;
    if (!available) return;
    const step = Math.min(width * 0.58, (available - width) / (cards.length - 1));
    cards.forEach((card, index) => {
      card.style.marginLeft = index === 0 ? "0" : `${step - width}px`;
    });
  }
  function applyBubbles() {
    screen.querySelectorAll(".seat").forEach(seat => {
      const existing = seat.querySelector(".seat-bubble");
      if (existing) existing.remove();
      const bubble = ui.bubbles[seat.dataset.key];
      if (!bubble) return;
      const isEmoji = EMOJIS.includes(bubble.text);
      seat.appendChild(el("div", `seat-bubble${isEmoji ? " is-emoji" : ""}`, bubble.text));
    });
  }

  function showBubble(playerId, text) {
    const old = ui.bubbles[playerId];
    if (old) window.clearTimeout(old.timer);
    const timer = window.setTimeout(() => {
      if (!ui) return;
      delete ui.bubbles[playerId];
      applyBubbles();
    }, 2800);
    ui.bubbles[playerId] = { text, timer };
    applyBubbles();
    if (text === "UNO!") sound.uno(); else sound.emote();
  }

  function renderDevPanel() {
    const panel = screen.querySelector("[data-dev-panel]");
    panel.hidden = !SHOW_DEV_PANEL;
    if (!SHOW_DEV_PANEL) return;
    const count = state.players.length;
    const playing = isPlaying();
    const hasGuestBot = getOthers().some(player => player.id !== state.room.hostId);
    panel.querySelector('[data-dev="add"]').disabled = count >= state.room.maxPlayers;
    panel.querySelector('[data-dev="remove"]').disabled = !hasGuestBot || (playing && count <= 2);
    ["turn", "dir", "redeal", "myturn", "oppplay", "oppdraw"].forEach(name => {
      panel.querySelector(`[data-dev="${name}"]`).disabled = !playing;
    });
    panel.querySelector("[data-dev-phase]").textContent = inGame() ? "切換：等待中" : "切換：對局中";
    panel.querySelector('[data-dev="host"]').classList.toggle("is-on", isHost());
    panel.querySelector('[data-dev="guest"]').classList.toggle("is-on", !isHost());
  }

  // 結算視窗由 state.results 決定要不要出現
  function renderResults() {
    const { results } = state;
    if (results) {
      const key = `${results.kind}:${results.round}`;
      const showing = !screen.querySelector("[data-ov]").hidden && screen.querySelector("[data-ov-card]").classList.contains("is-results");
      if (ui.resultsKey !== key || !showing) {
        ui.resultsKey = key;
        openResults(results);
      }
    } else if (ui.resultsKey) {
      ui.resultsKey = "";
      const card = screen.querySelector("[data-ov-card]");
      if (card.classList.contains("is-results")) closeOverlay();
    }
  }

  function checkTurnChange() {
    if (!isPlaying()) {
      ui.lastTurnKey = "";
      return;
    }
    if (ui.dealing) return;
    const key = `${state.table.turnPlayerId}:${state.table.turnStartedAt}`;
    if (key === ui.lastTurnKey) return;
    ui.lastTurnKey = key;
    if (isMyTurn()) announceMyTurn(); else sound.otherTurn();
  }

  function announceMyTurn() {
    const banner = screen.querySelector("[data-turn-banner]");
    banner.hidden = false;
    pulseClass(banner, "is-show");
    pulseClass(screen.querySelector(".room-hand"), "is-turn-glow");
    sound.yourTurn();
    window.clearTimeout(announceMyTurn.timer);
    announceMyTurn.timer = window.setTimeout(() => { banner.hidden = true; }, 1500);
  }

  function showNotice(message) {
    const notice = screen.querySelector("[data-room-notice]");
    notice.textContent = message;
    notice.hidden = false;
    window.clearTimeout(showNotice.timer);
    showNotice.timer = window.setTimeout(() => { notice.hidden = true; }, 2600);
  }
  // ================================
  // 伺服器訊息：先播事件動畫，再 render(state)
  // ================================
  function receive(message) {
    inbox = inbox.then(() => applyMessage(message)).catch(error => console.error(error));
  }

  async function applyMessage({ state: next, events = [] }) {
    if (!screen || !ui || !next) return;
    const session = ui;
    const animated = events.some(event => FX[event.type] && FX[event.type].animated);
    if (animated) setBusy(true);
    for (const event of events) {
      const fx = FX[event.type];
      if (fx && fx.before) await fx.before(event, next);
      if (ui !== session) return;
    }
    render(next);
    for (const event of events) {
      const fx = FX[event.type];
      if (fx && fx.after) await fx.after(event);
      if (ui !== session) return;
    }
    if (animated) {
      setBusy(false);
      renderControls();
    }
  }

  // 每種事件的畫面效果：before 在畫新狀態之前（用舊的位置起飛），after 在之後
  const FX = {
    [E.DEALT]: {
      animated: true,
      before: () => { ui.dealing = true; },
      after: async () => {
        await dealAnimation();
        ui.dealing = false;
        checkTurnChange();
      }
    },
    [E.CARD_PLAYED]: {
      animated: true,
      before: async event => {
        const mine = event.playerId === state.meId;
        const from = mine ? handButton(event.card.id) : seatAvatar(event.playerId);
        const flight = flyCard(from, discardSlot(), event.card.face, { duration: mine ? 380 : 420, fromRotate: mine ? cardRot(from) : 0, toRotate: (Math.random() - 0.5) * 16 });
        if (mine && from) from.style.visibility = "hidden";
        await flight;
      },
      after: async event => {
        pulseClass(discardSlot(), "is-landing");
        playCardSound(event.card.face);
        if (event.playerId !== state.meId) {
          const colorNote = event.chosenColor ? `，指定${COLOR_NAMES[event.chosenColor]}` : "";
          showNotice(`${nameOf(event.playerId)} 出了 ${cardLabel(event.card.face)}${colorNote}`);
        }
        await wait(350);
      }
    },
    [E.CARD_DRAWN]: {
      animated: true,
      before: async event => {
        if (event.playerId === state.meId) return;
        sound.draw();
        const flights = [];
        for (let i = 0; i < event.count; i += 1) flights.push(flyCard(drawPileTop(), seatAvatar(event.playerId), "card_back", { duration: 380, delay: i * 120 }));
        await Promise.all(flights);
      },
      after: async event => {
        if (event.playerId !== state.meId) {
          pulseClass(seatAvatar(event.playerId), "is-bump");
          return;
        }
        sound.draw();
        const cards = event.cards || [];
        await Promise.all(cards.map(async (card, index) => {
          const button = handButton(card.id);
          if (!button) return;
          if (compactHandQuery.matches && index === cards.length - 1) {
            button.scrollIntoView({ behavior: reduceMotion() ? "auto" : "smooth", block: "nearest", inline: "nearest" });
          }
          if (!reduceMotion()) button.style.visibility = "hidden";
          await flyCard(drawPileTop(), button, "card_back", { duration: 420, delay: index * 140, toRotate: cardRot(button) });
          button.style.visibility = "";
          pulseClass(button, "is-flip-in");
        }));
        if (cards.length === 1) showNotice(`你抽到了 ${cardLabel(cards[0].face)}`);
        else if (cards.length) showNotice(`你被罰抽了 ${cards.length} 張`);
      }
    },
    [E.PLAYER_JOINED]: {
      before: event => { ui.justJoined.add(event.playerId); },
      after: event => {
        sound.playerJoin();
        showNotice(`${nameOf(event.playerId)} 加入了房間`);
      }
    },
    [E.PLAYER_LEFT]: {
      after: event => {
        sound.playerLeave();
        showNotice(`${event.name} 離開了房間`);
      }
    },
    [E.HOST_CHANGED]: {
      after: event => {
        if (event.toId === state.meId) openHostNotice("you", nameOf(event.fromId));
        else if (event.fromId === state.meId) openHostNotice("away", nameOf(event.toId));
        else showNotice(`${nameOf(event.toId)} 成為新房主`);
      }
    },
    [E.CONNECTION]: {
      after: event => {
        const name = nameOf(event.playerId);
        showNotice(event.connected ? `${name} 已重新連線` : `${name} 斷線了，等待重新連線…`);
        if (event.connected) sound.success(); else sound.error();
      }
    },
    [E.UNO_CALLED]: { after: event => showBubble(event.playerId, "UNO!") },
    [E.CHAT]: { after: event => showBubble(event.playerId, event.text) },
    [E.ITEM_USED]: {
      after: event => {
        const item = ITEMS.find(entry => entry.key === event.itemKey);
        if (!item) return;
        const toName = event.targetId ? displayName(event.targetId) : (item.needsTarget ? "對手" : "所有人");
        showItemTip(nameOf(event.playerId), toName, item, event.playerId === state.meId);
        sound.item();
      }
    },
    [E.NOTICE]: { after: event => showNotice(event.text) },
    [E.ERROR]: {
      after: event => {
        sound.error();
        showNotice(event.message || "操作失敗");
      }
    }
  };

  // 發牌：牌從牌堆一張張飛到你的手牌，對手座位也各收到幾張牌背
  async function dealAnimation() {
    const buttons = Array.from(screen.querySelectorAll(".hand-card"));
    const source = drawPileTop();
    screen.querySelector(".room-hand").scrollLeft = 0;
    if (!reduceMotion()) buttons.forEach(button => { button.style.visibility = "hidden"; });
    const seats = getOthers().map(player => seatAvatar(player.id)).filter(Boolean);
    const step = 110;
    const flights = [];
    buttons.forEach((button, index) => {
      const delay = index * step;
      flights.push(flyCard(source, button, "card_back", { delay, duration: 360, toRotate: cardRot(button) }).then(() => {
        button.style.visibility = "";
        pulseClass(button, "is-flip-in");
        if (!reduceMotion() || index === 0) sound.deal();
      }));
      if (index < 3) {
        seats.forEach((avatar, seatIndex) => {
          flights.push(flyCard(source, avatar, "card_back", { delay: delay + (seatIndex + 1) * (step / (seats.length + 1)), duration: 320 }));
        });
      }
    });
    await Promise.all(flights);
  }

  // ================================
  // dispatch(action)：所有操作的單一入口
  // ================================
  function dispatch(action) {
    if (!action || !state || !transport) return;
    const { type } = action;

    if (type.startsWith("ui/")) {
      handleUiAction(action);
      return;
    }
    if (type.startsWith("dev/")) {
      if (typeof transport.simulate === "function") transport.simulate(type.slice(4));
      return;
    }

    // 介面先做最基本的檢查與回饋，真正的判斷交給伺服器
    if ((type === A.PLAY || type === A.DRAW) && (!isMyTurn() || ui.busy)) return;
    if (type === A.PLAY) ui.selectedId = null;
    if (type === A.READY || type === A.START || type === A.NEXT_ROUND || type === A.RESTART) sound.tap();
    if (type === A.CHAT) closeEmote();

    transport.send(action);
    if (type === A.LEAVE) leave();
  }

  function handleUiAction(action) {
    switch (action.type) {
      case UI.SELECT_CARD: {
        const card = state.hand.find(entry => entry.id === action.cardId);
        if (!card || !card.playable || ui.busy) return;
        ui.selectedId = ui.selectedId === card.id ? null : card.id;
        screen.querySelectorAll(".hand-card").forEach(node => {
          node.classList.toggle("is-selected", node.dataset.cardId === ui.selectedId);
        });
        const button = handButton(card.id);
        if (button && compactHandQuery.matches) button.scrollIntoView({ behavior: reduceMotion() ? "auto" : "smooth", block: "nearest", inline: "nearest" });
        sound.tap();
        renderControls();
        break;
      }
      case UI.CHOOSE_COLOR: {
        const card = state.hand.find(entry => entry.id === action.cardId);
        sound.tap();
        openColorPicker(card ? cardLabel(card.face) : "萬用牌");
        ui.pendingWildId = card ? card.id : null;
        break;
      }
      case UI.OPEN_ITEMS:
        sound.tap();
        openItems(action.itemKey ? ITEMS.find(item => item.key === action.itemKey) : null);
        break;
      case UI.TOGGLE_EMOTE:
        sound.tap();
        toggleEmote();
        break;
      case UI.REQUEST_LEAVE:
        requestLeave();
        break;
      default:
        break;
    }
  }

  // 把畫面上的點擊翻譯成 action
  function handleClick(event) {
    const target = event.target;
    const hit = selector => target.closest(selector);

    if (handleOverlayClick(event)) return;
    if (!hit("[data-emote-pop], [data-tool=\"emote\"]")) closeEmote();

    if (hit("[data-room-leave]")) {
      dispatch({ type: UI.REQUEST_LEAVE });
    } else if (hit("[data-room-copy]")) {
      const button = hit("[data-room-copy]");
      sound.tap();
      copyText(state.room.code, () => flash(button, "已複製"));
    } else if (hit("[data-room-share]")) {
      sound.tap();
      shareLink(hit("[data-room-share]"));
    } else if (hit("[data-room-start]")) {
      if (hit("[data-room-start]").disabled) return;
      if (isHost()) dispatch({ type: A.START });
      else dispatch({ type: A.READY, ready: !(getMe() && getMe().isReady) });
    } else if (hit(".hand-card")) {
      if (isPlaying()) dispatch({ type: UI.SELECT_CARD, cardId: hit(".hand-card").dataset.cardId });
    } else if (hit("[data-game-action]")) {
      const button = hit("[data-game-action]");
      if (button.disabled) return;
      const kind = button.dataset.gameAction;
      if (kind === "play") {
        const card = state.hand.find(entry => entry.id === ui.selectedId);
        if (!card) return;
        if (card.face.startsWith("wild")) dispatch({ type: UI.CHOOSE_COLOR, cardId: card.id });
        else dispatch({ type: A.PLAY, cardId: card.id });
      } else if (kind === "draw") {
        dispatch({ type: A.DRAW });
      } else if (kind === "uno") {
        dispatch({ type: A.UNO });
      }
    } else if (hit("[data-tool]")) {
      dispatch(hit("[data-tool]").dataset.tool === "emote" ? { type: UI.TOGGLE_EMOTE } : { type: UI.OPEN_ITEMS });
    } else if (hit("[data-emote-send]")) {
      dispatch({ type: A.CHAT, text: hit("[data-emote-send]").dataset.emoteSend });
    } else if (hit("[data-dev-toggle]")) {
      const toggle = hit("[data-dev-toggle]");
      const body = screen.querySelector("[data-dev-body]");
      body.hidden = !body.hidden;
      toggle.setAttribute("aria-expanded", String(!body.hidden));
    } else if (hit("[data-dev]")) {
      const name = hit("[data-dev]").dataset.dev;
      if (name === "color") openColorPicker("萬用牌");
      else if (name === "items") dispatch({ type: UI.OPEN_ITEMS });
      else dispatch({ type: `dev/${name}` });
    } else if (hit("[data-room-audio]")) {
      const lobbyButton = document.querySelector('[data-audio="sfx"]');
      if (lobbyButton) lobbyButton.click();
    }
  }

  function handleOverlayClick(event) {
    const target = event.target;
    const hit = selector => target.closest(selector);
    const backdrop = screen.querySelector("[data-ov]");

    if (target === backdrop) {
      if (overlayDismissible) closeOverlay();
      return true;
    }
    if (hit("[data-ov-close]")) {
      closeOverlay();
    } else if (hit("[data-pick-color]")) {
      const color = hit("[data-pick-color]").dataset.pickColor;
      const wildId = ui.pendingWildId;
      closeOverlay();
      sound.colorPick();
      if (wildId) dispatch({ type: A.PLAY, cardId: wildId, chosenColor: color });
      else showNotice(`你選了${COLOR_NAMES[color]}（畫面展示）`);
    } else if (hit("[data-use-item]")) {
      const item = ITEMS.find(entry => entry.key === hit("[data-use-item]").dataset.useItem);
      if (item.needsTarget) {
        dispatch({ type: UI.OPEN_ITEMS, itemKey: item.key });
      } else {
        closeOverlay();
        dispatch({ type: A.USE_ITEM, itemKey: item.key });
      }
    } else if (hit("[data-item-target]")) {
      const button = hit("[data-item-target]");
      closeOverlay();
      dispatch({ type: A.USE_ITEM, itemKey: button.dataset.itemKey, targetId: button.dataset.itemTarget });
    } else if (hit("[data-items-back]")) {
      dispatch({ type: UI.OPEN_ITEMS });
    } else if (hit("[data-confirm-leave]")) {
      closeOverlay();
      dispatch({ type: A.LEAVE });
    } else if (hit("[data-result-again]")) {
      dispatch({ type: A.RESTART });
    } else if (hit("[data-result-next]")) {
      dispatch({ type: A.NEXT_ROUND });
    } else if (hit("[data-result-lobby]")) {
      closeOverlay();
      dispatch({ type: A.LEAVE });
    } else {
      return false;
    }
    return true;
  }

  // ---------- 小工具 ----------
  function syncAudioLabel() {
    if (!screen) return;
    const lobbyButton = document.querySelector('[data-audio="sfx"]');
    const isOn = !lobbyButton || lobbyButton.getAttribute("aria-pressed") !== "false";
    const button = screen.querySelector("[data-room-audio]");
    button.setAttribute("aria-pressed", String(isOn));
    button.querySelector(".audio-label").textContent = isOn ? "音效開啟" : "音效關閉";
  }
  function flash(button, text) {
    if (!button.dataset.label) button.dataset.label = button.textContent;
    button.textContent = text;
    button.classList.add("is-done");
    window.clearTimeout(button._flashTimer);
    button._flashTimer = window.setTimeout(() => {
      button.textContent = button.dataset.label;
      button.classList.remove("is-done");
    }, 1600);
  }
  function copyText(text, onDone) {
    const fallback = () => {
      const input = el("input");
      input.value = text;
      document.body.appendChild(input);
      input.select();
      try { document.execCommand("copy"); onDone(); } catch (error) { /* 無法複製時維持原狀 */ }
      input.remove();
    };

    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(onDone, fallback);
    } else {
      fallback();
    }
  }
  function getInviteLink() {
    const url = new URL(window.location.href);
    url.search = "";
    url.hash = "";
    url.searchParams.set("room", state.room.code);
    return url.toString();
  }

  function shareLink(button) {
    const link = getInviteLink();
    const data = { title: `加入「${state.room.name}」`, text: `來玩 UNO！房間代碼 ${state.room.code}`, url: link };
    if (navigator.share) {
      navigator.share(data).catch(() => { /* 使用者取消分享 */ });
    } else {
      copyText(link, () => flash(button, "連結已複製"));
    }
  }

  // ---------- 彈窗、面板、提示 ----------
  function avatarFor(name, colorIndex, extra) {
    const node = el("div", `mini-avatar ${extra || ""}`.trim());
    node.dataset.color = AVATAR_COLORS[colorIndex % AVATAR_COLORS.length];
    node.textContent = Array.from(name)[0] || "?";
    return node;
  }
  function overlayHead(eyebrow, title, intro) {
    const head = el("div", "ov-head");
    head.appendChild(el("div", "ov-eyebrow", eyebrow));
    head.appendChild(el("h2", "ov-title", title));
    if (intro) head.appendChild(el("p", "ov-intro", intro));
    return head;
  }
  function closeButton() {
    const button = el("button", "ov-close");
    button.type = "button";
    button.dataset.ovClose = "";
    button.setAttribute("aria-label", "關閉視窗");
    button.textContent = "✕";
    return button;
  }
  function overlayButton(label, kind, attrs = {}) {
    const button = el("button", `ov-btn ${kind || ""}`.trim(), label);
    button.type = "button";
    Object.entries(attrs).forEach(([key, value]) => { button.dataset[key] = value; });
    return button;
  }
  function showOverlay(nodes, options = {}) {
    const backdrop = screen.querySelector("[data-ov]");
    const card = screen.querySelector("[data-ov-card]");
    if (backdrop.hidden) lastFocus = document.activeElement;
    overlayDismissible = options.dismissible !== false;
    card.textContent = "";
    card.className = `ov-card ${options.className || ""}`.trim();
    if (overlayDismissible) card.appendChild(closeButton());
    nodes.forEach(node => card.appendChild(node));
    card.setAttribute("aria-label", options.label || "彈出視窗");
    backdrop.hidden = false;
    closeEmote();
    const first = card.querySelector("[data-autofocus]") || card.querySelector("button:not(:disabled)") || card;
    first.focus({ preventScroll: true });
  }
  function closeOverlay() {
    if (ui) ui.pendingWildId = null;
    if (!screen) return;
    const backdrop = screen.querySelector("[data-ov]");
    if (backdrop.hidden) return;
    backdrop.hidden = true;
    screen.querySelector("[data-ov-card]").textContent = "";
    if (lastFocus && document.contains(lastFocus)) lastFocus.focus({ preventScroll: true });
    lastFocus = null;
    // 結算還沒結束時，被其他視窗蓋掉的結算畫面要再打開
    if (state && state.results && ui) window.setTimeout(() => { if (state && state.results && ui) renderResults(); }, 0);
  }

  // 1. 萬用牌選色視窗
  function openColorPicker(cardLabel) {
    const grid = el("div", "color-grid");
    ["red", "blue", "yellow", "green"].forEach(color => {
      const button = el("button", "color-option");
      button.type = "button";
      button.dataset.pickColor = color;
      button.dataset.color = color;
      button.appendChild(el("span", "color-option-name", COLOR_LABELS[color]));
      grid.appendChild(button);
    });
    const actions = el("div", "ov-actions");
    actions.appendChild(overlayButton("取消，換一張牌", "is-ghost", { ovClose: "" }));
    showOverlay([
      overlayHead("WILD", "選擇下一個顏色", `你打出了「${cardLabel}」，請選一個顏色讓遊戲繼續。`),
      grid,
      actions
    ], { label: "選擇顏色", className: "is-compact" });
  }
  // 2. 道具面板（可選目標）
  function openItems(pendingItem) {
    const myTurn = isMyTurn();
    const others = getOthers();

    if (pendingItem) {
      const list = el("div", "target-list");
      others.forEach(player => {
        const button = el("button", "target-option");
        button.type = "button";
        button.dataset.itemTarget = player.id;
        button.dataset.itemKey = pendingItem.key;
        button.appendChild(avatarFor(player.name, colorIndexOf(player.id)));
        button.appendChild(el("span", "target-name", player.name));
        if (inGame()) button.appendChild(el("span", "target-meta", `${player.handCount} 張`));
        list.appendChild(button);
      });
      const actions = el("div", "ov-actions");
      actions.appendChild(overlayButton("返回道具", "is-ghost", { itemsBack: "" }));
      showOverlay([overlayHead("ITEM", `「${pendingItem.name}」要對誰使用？`, pendingItem.desc), list, actions], { label: "選擇目標", className: "is-compact" });
      return;
    }

    const grid = el("div", "item-grid");
    ITEMS.forEach(item => {
      const count = state.items[item.key] || 0;
      const card = el("article", "item-card");
      if (!count) card.classList.add("is-empty");
      const art = el("div", "item-art");
      const img = el("img");
      img.src = `assets/item_${item.key}.svg`;
      img.alt = "";
      art.appendChild(img);
      art.appendChild(el("b", "item-count", `×${count}`));
      card.appendChild(art);
      card.appendChild(el("h3", "item-name", item.name));
      card.appendChild(el("p", "item-desc", item.desc));
      const use = overlayButton(count ? "使用" : "已用完", "is-primary", { useItem: item.key });
      use.disabled = !count || !myTurn;
      card.appendChild(use);
      grid.appendChild(card);
    });
    const turnName = isPlaying() ? nameOf(state.table.turnPlayerId) : "其他人";
    const note = el("p", "ov-note", myTurn ? "選擇要使用的道具。" : `道具只能在輪到你時使用（目前輪到 ${turnName}）。`);
    showOverlay([overlayHead("ITEMS", "我的道具", "每種道具的數量會顯示在圖片右下角。"), grid, note], { label: "道具面板", className: "is-wide" });
  }

  // 道具提示（頂部橫幅）
  function showItemTip(fromName, toName, item, fromMe) {
    const tip = screen.querySelector("[data-item-tip]");
    tip.textContent = "";
    const img = el("img");
    img.src = `assets/item_${item.key}.svg`;
    img.alt = "";
    const text = el("div", "item-tip-text");
    const line = el("div", "item-tip-line");
    line.appendChild(el("b", "", fromMe ? "你" : fromName));
    line.appendChild(document.createTextNode(" 對 "));
    line.appendChild(el("b", "", toName));
    line.appendChild(document.createTextNode(" 使用了 "));
    line.appendChild(el("b", "is-item", item.name));
    text.appendChild(line);
    text.appendChild(el("small", "", item.desc));
    tip.appendChild(img);
    tip.appendChild(text);
    tip.hidden = false;
    tip.classList.remove("is-in");
    void tip.offsetWidth;
    tip.classList.add("is-in");
    window.clearTimeout(tipTimer);
    tipTimer = window.setTimeout(() => { tip.hidden = true; }, 3600);
    sound.open();
  }
  // 3. 表情與快速訊息
  function buildEmotePop() {
    const grid = screen.querySelector("[data-emote-grid]");
    const list = screen.querySelector("[data-quick-list]");
    EMOJIS.forEach(emoji => {
      const button = el("button", "emote-btn", emoji);
      button.type = "button";
      button.dataset.emoteSend = emoji;
      button.setAttribute("aria-label", `表情 ${emoji}`);
      grid.appendChild(button);
    });
    QUICK_MESSAGES.forEach(message => {
      const button = el("button", "quick-btn", message);
      button.type = "button";
      button.dataset.emoteSend = message;
      list.appendChild(button);
    });
  }
  function toggleEmote() {
    const pop = screen.querySelector("[data-emote-pop]");
    const open = pop.hidden;
    pop.hidden = !open;
    screen.querySelector('[data-tool="emote"]').setAttribute("aria-expanded", String(open));
  }
  function closeEmote() {
    if (!screen) return;
    const pop = screen.querySelector("[data-emote-pop]");
    if (pop.hidden) return;
    pop.hidden = true;
    screen.querySelector('[data-tool="emote"]').setAttribute("aria-expanded", "false");
  }
  // 4. 離開確認
  function requestLeave() {
    const others = getOthers();
    if (!others.length && !inGame()) {
      dispatch({ type: A.LEAVE });
      return;
    }
    let intro = `確定要離開「${state.room.name}」嗎？`;
    const nextHost = others[0];
    if (inGame()) intro = "遊戲還在進行中，現在離開會被視為棄權，這一局無法再加入。";
    else if (isHost() && nextHost) intro = `你是房主，離開後房主會移交給「${nextHost.name}」。`;

    const actions = el("div", "ov-actions");
    actions.appendChild(overlayButton("留下來", "is-ghost", { ovClose: "" }));
    actions.appendChild(overlayButton("離開房間", "is-danger", { confirmLeave: "" }));
    showOverlay([overlayHead("LEAVE", "要離開房間嗎？", intro), actions], { label: "離開房間確認", className: "is-compact" });
  }

  // 5. 房主移交提示
  function openHostNotice(kind, name) {
    const crown = el("div", "host-crown", "♛");
    const actions = el("div", "ov-actions");
    actions.appendChild(overlayButton("知道了", "is-primary", { ovClose: "", autofocus: "" }));
    const head = kind === "you"
      ? overlayHead("HOST", "你成為新房主了", `${name ? `「${name}」` : "原房主"}把房主移交給你。現在由你決定什麼時候開始遊戲。`)
      : overlayHead("HOST", "房主已移交", `你已把房主移交給「${name}」，之後由他決定開始遊戲。`);
    const buttons = actions.querySelector("button");
    buttons.setAttribute("data-autofocus", "");
    showOverlay([crown, head, actions], { label: "房主移交", className: "is-compact is-center" });
  }
  // 6. 回合／遊戲結算（資料來自 state.results）
  function openResults(results) {
    const isGame = results.kind === "game";
    const rows = results.rows;
    const winnerIsMe = results.winnerId === state.meId;
    const label = id => (id === state.meId ? `${nameOf(id)}（你）` : nameOf(id));
    const children = [];
    const title = isGame
      ? (winnerIsMe ? "你贏得了這場遊戲！" : `${nameOf(results.winnerId)} 贏得了這場遊戲`)
      : `${displayName(results.winnerId)} 先出完牌了！`;
    children.push(overlayHead(isGame ? "GAME OVER" : `ROUND ${results.round}`, isGame ? "遊戲結束" : "本回合結束", title));

    if (isGame) {
      const podium = el("div", "podium");
      [[rows[1], 2], [rows[0], 1], [rows[2], 3]].forEach(([row, place]) => {
        if (!row) return;
        const slot = el("div", `podium-slot place-${place}`);
        if (place === 1) slot.appendChild(el("span", "podium-crown", "♛"));
        slot.appendChild(avatarFor(nameOf(row.playerId), colorIndexOf(row.playerId), "is-big"));
        slot.appendChild(el("div", "podium-name", label(row.playerId)));
        slot.appendChild(el("div", "podium-step", String(place)));
        podium.appendChild(slot);
      });
      children.push(podium);
    }

    const table = el("div", "rank-table");
    const header = el("div", "rank-row is-head");
    ["名次", "玩家", isGame ? "回合勝場" : "剩牌", isGame ? "總分" : "本回合 / 總分"].forEach(text => header.appendChild(el("span", "", text)));
    table.appendChild(header);
    rows.forEach(row => {
      const line = el("div", "rank-row");
      if (row.playerId === state.meId) line.classList.add("is-me");
      line.appendChild(el("span", "rank-pos", String(row.rank)));
      const who = el("span", "rank-who");
      who.appendChild(avatarFor(nameOf(row.playerId), colorIndexOf(row.playerId)));
      who.appendChild(el("b", "", label(row.playerId)));
      line.appendChild(who);
      if (isGame) {
        line.appendChild(el("span", "", `${row.wins} 勝`));
        line.appendChild(el("span", "rank-score", String(row.totalScore)));
      } else {
        line.appendChild(el("span", "", row.cardsLeft ? `${row.cardsLeft} 張` : "出完"));
        line.appendChild(el("span", "rank-score", `${row.roundScore ? `+${row.roundScore}` : "0"} / ${row.totalScore}`));
      }
      table.appendChild(line);
    });
    children.push(table);

    const actions = el("div", "ov-actions is-stack");
    if (isGame) {
      const again = overlayButton(isHost() ? "再來一局" : "等待房主再來一局…", "is-primary", { resultAgain: "" });
      again.disabled = !isHost();
      actions.appendChild(again);
    } else {
      actions.appendChild(overlayButton("下一回合", "is-primary", { resultNext: "" }));
    }
    actions.appendChild(overlayButton("回大廳", "is-ghost", { resultLobby: "" }));
    children.push(actions);

    showOverlay(children, { dismissible: false, label: isGame ? "遊戲結算" : "回合結算", className: "is-wide is-results" });
    if (!isGame) sound.roundEnd(); else if (winnerIsMe) sound.win(); else sound.lose();
  }

  function handleKeydown(event) {
    if (!screen || screen.hidden) return;
    const backdrop = screen.querySelector("[data-ov]");
    if (event.key === "Escape") {
      if (!backdrop.hidden) {
        if (overlayDismissible) closeOverlay();
      } else {
        closeEmote();
      }
    } else if (event.key === "Tab" && !backdrop.hidden) {
      const focusable = Array.from(backdrop.querySelectorAll("button:not(:disabled)"));
      if (!focusable.length) {
        event.preventDefault();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
  }
  // ================================
  // 進入／離開房間
  // ================================
  function enter(room, options = {}) {
    if (!screen) {
      screen = buildScreen();
      document.body.appendChild(screen);
      screen.addEventListener("click", handleClick);
      const lobbyButton = document.querySelector('[data-audio="sfx"]');
      if (lobbyButton && "MutationObserver" in window) {
        audioObserver = new MutationObserver(syncAudioLabel);
        audioObserver.observe(lobbyButton, { attributes: true, attributeFilter: ["aria-pressed"] });
      }
      window.addEventListener("resize", layoutHand);
      if (typeof compactHandQuery.addEventListener === "function") {
        compactHandQuery.addEventListener("change", () => { if (state && ui) renderHand(); });
      }
      buildEmotePop();
    }

    ui = createUiState();
    onLeave = options.onLeave;
    // 之後接伺服器：把這行換成真正的連線物件（方法相同）
    transport = options.transport || window.UnoMockServer.create({ room, isHost: Boolean(options.isHost), playerName: options.playerName });
    unsubscribe = transport.subscribe(receive);
    inbox = Promise.resolve();

    screen.hidden = false;
    render(transport.getState());
    document.addEventListener("keydown", handleKeydown);
    document.body.classList.add("is-in-room");
    window.scrollTo(0, 0);
    const leaveButton = screen.querySelector("[data-room-leave]");
    if (leaveButton) leaveButton.focus({ preventScroll: true });
  }

  function leave() {
    if (!screen || screen.hidden) return;
    const callback = onLeave;
    Object.values(ui.bubbles).forEach(bubble => window.clearTimeout(bubble.timer));
    window.clearTimeout(tipTimer);
    window.clearTimeout(restartTimer.warn);
    window.clearTimeout(announceMyTurn.timer);
    if (unsubscribe) unsubscribe();
    if (transport) transport.close();
    screen.querySelectorAll(".fly-card").forEach(node => node.remove());
    screen.classList.remove("is-animating");
    screen.querySelector("[data-turn-banner]").hidden = true;
    screen.querySelector("[data-item-tip]").hidden = true;
    closeOverlay();
    closeEmote();
    document.removeEventListener("keydown", handleKeydown);
    screen.hidden = true;
    document.body.classList.remove("is-in-room");
    state = null;
    ui = null;
    transport = null;
    unsubscribe = null;
    onLeave = null;
    sound.close();
    if (typeof callback === "function") callback();
  }

  window.UnoRoom = { enter, leave, dispatch, render };
})();
