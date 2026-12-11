(() => {
  "use strict";

  // 房間／牌桌畫面（階段 1：只做畫面，使用假資料，不含遊戲與連線邏輯）
  const AVATAR_COLORS = ["red", "teal", "yellow", "green"];
  const MOCK_NAMES = ["阿藍", "綠茶", "小紅", "米米", "阿哲", "小夏", "大熊", "琪琪", "阿宏"];
  // 階段 3 假資料：棄牌堆最上面是藍色 5；playable 只是畫面用的標記，不是真正的出牌規則
  const MOCK_TOP_CARD = { face: "num5_blue", color: "blue" };
  const MOCK_HAND = [
    { id: "c1", face: "num5_red", label: "紅色 5", playable: true },
    { id: "c2", face: "num3_blue", label: "藍色 3", playable: true },
    { id: "c3", face: "skip_blue", label: "藍色跳過", playable: true },
    { id: "c4", face: "plus2_yellow", label: "黃色 +2", playable: false },
    { id: "c5", face: "num7_green", label: "綠色 7", playable: false },
    { id: "c6", face: "reverse_red", label: "紅色迴轉", playable: false },
    { id: "c7", face: "wild", label: "萬用牌", playable: true },
    { id: "c8", face: "wild_draw4", label: "萬用 +4", playable: true },
    { id: "c9", face: "num9_yellow", label: "黃色 9", playable: false }
  ];
  const MOCK_HAND_COUNTS = [1, 6, 4, 8, 3, 5, 2, 9, 7];
  const COLOR_LABELS = { red: "紅", blue: "藍", yellow: "黃", green: "綠" };
  const TURN_SECONDS = 15;

  // 階段 4 假資料：道具文字只是占位，之後依你的遊戲規則再改
  const ITEMS = [
    { key: "draw_ten", name: "抽十張", desc: "指定一位玩家，讓他抽 10 張牌。", needsTarget: true },
    { key: "mirror_shield", name: "鏡面護盾", desc: "擋下下一次的懲罰，並反彈給對方。", needsTarget: false },
    { key: "rotation", name: "輪轉", desc: "所有玩家把手牌傳給下一位。", needsTarget: false },
    { key: "swap_hand", name: "交換手牌", desc: "指定一位玩家，和他交換整副手牌。", needsTarget: true }
  ];
  const ITEM_START_COUNTS = { draw_ten: 1, mirror_shield: 2, rotation: 1, swap_hand: 1 };
  const EMOJIS = ["😀", "😂", "😮", "😭", "😡", "👍", "👏", "🎉"];
  const QUICK_MESSAGES = ["快點出牌～", "好牌！", "手下留情…", "再來一局！", "GG"];
  const MOCK_TOTALS = [520, 410, 330, 260, 180, 120, 90, 60, 30];
  const MOCK_WINS = [3, 2, 1, 1, 0, 0, 0, 0, 0];
  const COLOR_NAMES = { red: "紅色", blue: "藍色", yellow: "黃色", green: "綠色" };

  const SHOW_DEV_PANEL = true; // 開發用假資料面板，正式上線時改成 false
  const MIN_PLAYERS_TO_START = 2;

  let screen = null;
  let current = null;
  let copyTimer = null;
  let audioObserver = null;

  const sound = new Proxy({}, {
    get: (_, name) => (...args) => {
      try {
        const api = window.GameAudio;
        if (api && typeof api[name] === "function") return api[name](...args);
      } catch (error) { /* 音效失敗不影響畫面 */ }
      return undefined;
    }
  });

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  // 假資料：others = 其他玩家（其中一位可為房主），meIsHost = 自己是否為房主
  function buildMockState(room, isHost) {
    const others = [];
    if (!isHost) {
      others.push({ name: room.host || "房主", isHost: true });
      const extra = Math.max(0, Math.min(room.players, room.maxPlayers - 1) - 1);
      for (let i = 0; i < extra; i += 1) others.push({ name: MOCK_NAMES[i % MOCK_NAMES.length] });
    }
    return {
      others,
      meIsHost: isHost,
      nameCursor: others.length,
      phase: "waiting",
      turn: 0,
      direction: 1,
      drawCount: 48,
      hand: MOCK_HAND.map(card => ({ ...card })),
      selectedId: null,
      timerKey: "",
      currentColor: MOCK_TOP_CARD.color,
      items: { ...ITEM_START_COUNTS },
      bubbles: {}
    };
  }

  function getPlayers() {
    const me = { name: current.playerName, isMe: true, isHost: current.meIsHost };
    return [...current.others, me];
  }

  function getHostName() {
    const host = getPlayers().find(player => player.isHost);
    return host ? host.name : "";
  }

  function createSeat(player, colorIndex, extraClass, meta = {}) {
    const seat = el("div", `seat ${extraClass || ""}`.trim());
    if (player && player.justJoined) seat.classList.add("is-new");
    seat.dataset.color = AVATAR_COLORS[colorIndex % AVATAR_COLORS.length];

    const avatar = el("div", "seat-avatar");
    if (player) {
      avatar.textContent = Array.from(player.name)[0] || "?";
      if (player.isHost) avatar.appendChild(el("span", "seat-crown", "♛"));
      if (player.isMe) seat.classList.add("is-me");
    } else {
      avatar.textContent = "＋";
      seat.classList.add("is-empty");
    }

    if (player && meta.count !== undefined) {
      const badge = el("div", "seat-count");
      badge.appendChild(el("span", "mini-card"));
      badge.appendChild(el("b", "", String(meta.count)));
      badge.setAttribute("aria-label", `剩 ${meta.count} 張牌`);
      avatar.appendChild(badge);
      if (meta.count === 1) avatar.appendChild(el("span", "seat-uno", "UNO!"));
    }
    if (meta.isTurn) seat.classList.add("is-turn");
    seat.dataset.key = player ? (player.isMe ? "__me" : player.name) : "";
    if (player && player.offline) {
      seat.classList.add("is-offline");
      avatar.appendChild(el("span", "seat-offline", "斷線中"));
    }

    seat.appendChild(avatar);
    seat.appendChild(el("div", "seat-name", player ? (player.isMe ? `${player.name}（你）` : player.name) : "等待玩家…"));
    if (player) seat.appendChild(el("div", "seat-info", player.isHost ? "房主" : "已加入"));
    return seat;
  }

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
        </div>
      </div>`;
    return root;
  }

  function isMyTurn() {
    return current.phase === "playing" && current.turn === getPlayers().length - 1;
  }

  function renderHand() {
    const hand = screen.querySelector("[data-room-hand]");
    hand.textContent = "";
    const playing = current.phase === "playing";
    const myTurn = isMyTurn();
    const cards = current.hand;
    const mid = (cards.length - 1) / 2;
    const rotStep = Math.min(5, 36 / Math.max(1, cards.length - 1));
    const liftStep = 2 * Math.min(1, 7 / cards.length);

    cards.forEach((card, index) => {
      const offset = index - mid;
      const playable = myTurn && card.playable;
      const button = el("button", "hand-card");
      button.type = "button";
      button.dataset.cardId = card.id;
      button.disabled = !playable;
      button.setAttribute("aria-label", card.label);
      button.classList.toggle("is-playable", playable);
      button.classList.toggle("is-dim", playing && !playable);
      button.classList.toggle("is-selected", playable && current.selectedId === card.id);
      button.style.setProperty("--rot", `${offset * rotStep}deg`);
      button.style.setProperty("--lift", `${offset * offset * liftStep}px`);
      if (!playing) button.tabIndex = -1;
      const img = el("img");
      img.src = `assets/${card.face}.svg`;
      img.alt = "";
      button.appendChild(img);
      hand.appendChild(button);
    });
    layoutHand();
  }

  // 依手牌張數與可用寬度決定重疊程度，張數多時自動擠一點
  function layoutHand() {
    if (!screen) return;
    const hand = screen.querySelector("[data-room-hand]");
    const cards = hand.querySelectorAll(".hand-card");
    if (cards.length < 2) return;
    const width = cards[0].offsetWidth;
    const available = hand.clientWidth - 24;
    if (!width || !available) return;
    const step = Math.min(width * 0.58, (available - width) / (cards.length - 1));
    cards.forEach((card, index) => {
      card.style.marginLeft = index === 0 ? "0" : `${step - width}px`;
    });
  }

  function updateGameButtons() {
    const myTurn = isMyTurn();
    const selected = current.hand.some(card => card.id === current.selectedId && card.playable);
    screen.querySelector('[data-game-action="draw"]').disabled = !myTurn;
    screen.querySelector('[data-game-action="play"]').disabled = !(myTurn && selected);
    screen.querySelector('[data-game-action="uno"]').disabled = false;
  }

  function restartTimer(key) {
    if (current.timerKey === key) return;
    current.timerKey = key;
    const fill = screen.querySelector("[data-room-timer-fill]");
    fill.style.animation = "none";
    void fill.offsetWidth;
    fill.style.animation = "";
    fill.style.animationDuration = `${TURN_SECONDS}s`;
  }

  // 對局畫面：棄牌堆、顏色、方向、輪到誰、計時條、手牌
  function renderGame(players) {
    const playing = current.phase === "playing";
    if (current.turn >= players.length) current.turn = players.length - 1;
    screen.dataset.phase = current.phase;
    screen.querySelector("[data-room-waiting]").hidden = playing;
    screen.querySelector("[data-room-game]").hidden = !playing;

    const discard = screen.querySelector("[data-room-discard]");
    const discardImg = screen.querySelector("[data-room-discard-img]");
    const direction = screen.querySelector("[data-room-direction]");
    const chip = screen.querySelector("[data-room-color]");

    discardImg.hidden = !playing;
    if (playing) {
      discardImg.src = `assets/${MOCK_TOP_CARD.face}.svg`;
      discard.dataset.color = current.currentColor;
      chip.dataset.color = current.currentColor;
      chip.querySelector("span").textContent = `目前顏色：${COLOR_LABELS[current.currentColor]}`;
    } else {
      delete discard.dataset.color;
    }

    const clockwise = current.direction === 1;
    direction.textContent = clockwise ? "↻" : "↺";
    direction.setAttribute("aria-label", `出牌方向：${clockwise ? "順時針" : "逆時針"}`);
    direction.classList.toggle("is-ccw", !clockwise);
    screen.querySelector("[data-room-draw-label]").textContent = playing ? `牌堆 ${current.drawCount}` : "牌堆";

    const itemTotal = Object.values(current.items).reduce((sum, count) => sum + count, 0);
    screen.querySelector("[data-room-item-total]").textContent = String(itemTotal);
    const dev = screen.querySelector("[data-dev-phase]");
    if (dev) dev.textContent = playing ? "切換：等待中" : "切換：對局中";

    if (playing) {
      const turnPlayer = players[current.turn];
      const myTurn = isMyTurn();
      screen.querySelector("[data-room-status]").textContent = myTurn ? "輪到你了！" : `輪到 ${turnPlayer.name}`;
      screen.querySelector("[data-room-hint]").textContent = `${clockwise ? "順時針" : "逆時針"} ・ 牌堆剩 ${current.drawCount} 張`;
      const label = screen.querySelector("[data-room-turn-label]");
      label.textContent = myTurn ? "輪到你出牌！選一張發亮的牌" : `等待 ${turnPlayer.name} 出牌…`;
      label.classList.toggle("is-mine", myTurn);
      restartTimer(`${current.turn}-${players.length}`);
      updateGameButtons();
    } else {
      current.timerKey = "";
    }

    renderHand();
  }

  function renderTable() {
    const table = screen.querySelector("[data-room-table]");
    table.querySelectorAll(".seat").forEach(node => node.remove());

    const { room } = current;
    const players = getPlayers();
    const me = players.find(player => player.isMe);
    const others = players.filter(player => !player.isMe);
    const playing = current.phase === "playing";
    const otherSlots = playing ? Math.max(1, others.length) : Math.max(1, room.maxPlayers - 1);

    // 其他座位：沿牌桌上半圈均分
    for (let i = 0; i < otherSlots; i += 1) {
      const player = others[i] || null;
      const meta = playing && player ? { count: player.handCount, isTurn: players[current.turn] && others[i] === players[current.turn] } : {};
      if (playing && !player) continue;
      const seat = createSeat(player, i + 1, "", meta);
      const angle = otherSlots === 1 ? 270 : 190 + i * (160 / (otherSlots - 1));
      const rad = angle * Math.PI / 180;
      seat.style.left = `${50 + 44 * Math.cos(rad)}%`;
      seat.style.top = `${49 + 34 * Math.sin(rad)}%`;
      table.appendChild(seat);
    }

    table.appendChild(createSeat(me, 0, "seat-me-slot", playing ? { isTurn: isMyTurn() } : {}));

    const count = players.length;
    screen.querySelector("[data-room-count]").textContent = `${count} / ${room.maxPlayers}`;
    screen.querySelector("[data-room-host]").textContent = `房主：${getHostName()}`;
    if (!playing) {
      screen.querySelector("[data-room-status]").textContent = count >= room.maxPlayers ? "人數已滿" : "等待玩家加入";
      screen.querySelector("[data-room-hint]").textContent = `還差 ${Math.max(0, room.maxPlayers - count)} 位玩家 ・ 目前 ${count} / ${room.maxPlayers}`;
      renderStartArea(count);
    }
    renderGame(players);
    applyBubbles();
    renderDevPanel(count);
    others.forEach(player => { player.justJoined = false; });
  }

  // 房主：開始遊戲按鈕（人數不足停用）；其他人：等待房主開始
  function renderStartArea(count) {
    const button = screen.querySelector("[data-room-start]");
    const hint = screen.querySelector("[data-room-start-hint]");

    if (current.meIsHost) {
      const enough = count >= MIN_PLAYERS_TO_START;
      button.textContent = "開始遊戲";
      button.disabled = !enough;
      button.classList.toggle("is-ready", enough);
      hint.textContent = enough ? "人到齊了就可以開始！" : `至少需要 ${MIN_PLAYERS_TO_START} 位玩家才能開始`;
    } else {
      button.textContent = "等待房主開始…";
      button.disabled = true;
      button.classList.remove("is-ready");
      hint.textContent = `房主「${getHostName()}」按下開始後就會發牌`;
    }
  }

  function renderDevPanel(count) {
    const panel = screen.querySelector("[data-dev-panel]");
    panel.hidden = !SHOW_DEV_PANEL;
    if (!SHOW_DEV_PANEL) return;
    const { room } = current;
    panel.querySelector('[data-dev="add"]').disabled = count >= room.maxPlayers;
    panel.querySelector('[data-dev="remove"]').disabled = !current.others.some(player => !player.isHost) || (current.phase === "playing" && count <= 2);
    panel.querySelector('[data-dev="turn"]').disabled = current.phase !== "playing";
    panel.querySelector('[data-dev="dir"]').disabled = current.phase !== "playing";
    panel.querySelector('[data-dev="host"]').classList.toggle("is-on", current.meIsHost);
    panel.querySelector('[data-dev="guest"]').classList.toggle("is-on", !current.meIsHost);
  }

  function showNotice(message) {
    const notice = screen.querySelector("[data-room-notice]");
    notice.textContent = message;
    notice.hidden = false;
    window.clearTimeout(showNotice.timer);
    showNotice.timer = window.setTimeout(() => { notice.hidden = true; }, 2600);
  }

  // 以下三個只是切換假資料畫面，不是遊戲邏輯
  function startGame() {
    if (getPlayers().length < MIN_PLAYERS_TO_START) {
      current.others.push({ name: MOCK_NAMES[current.nameCursor % MOCK_NAMES.length], justJoined: true });
      current.nameCursor += 1;
    }
    current.others.forEach((player, index) => {
      player.handCount = MOCK_HAND_COUNTS[index % MOCK_HAND_COUNTS.length];
    });
    current.phase = "playing";
    current.turn = getPlayers().length - 1;
    current.direction = 1;
    current.selectedId = null;
    current.timerKey = "";
    current.currentColor = MOCK_TOP_CARD.color;
    current.items = { ...ITEM_START_COUNTS };
    renderTable();
    sound.success();
  }

  function stopGame() {
    current.phase = "waiting";
    current.selectedId = null;
    renderTable();
  }

  function nextTurn() {
    const total = getPlayers().length;
    current.turn = (current.turn + current.direction + total) % total;
    current.selectedId = null;
  }

  function devAction(action) {
    const { room } = current;
    if (action === "add" && getPlayers().length < room.maxPlayers) {
      const name = MOCK_NAMES[current.nameCursor % MOCK_NAMES.length];
      current.nameCursor += 1;
      current.others.push({ name, justJoined: true, handCount: 7 });
      sound.success();
      showNotice(`${name} 加入了房間`);
    } else if (action === "remove" && !(current.phase === "playing" && getPlayers().length <= 2)) {
      for (let i = current.others.length - 1; i >= 0; i -= 1) {
        if (!current.others[i].isHost) {
          const [gone] = current.others.splice(i, 1);
          sound.close();
          showNotice(`${gone.name} 離開了房間`);
          break;
        }
      }
    } else if (action === "color") {
      openColorPicker("萬用牌");
      return;
    } else if (action === "items") {
      openItems();
      return;
    } else if (action === "itemtip") {
      const from = current.others[0] ? current.others[0].name : "阿藍";
      const item = ITEMS[Math.floor(Math.random() * ITEMS.length)];
      showItemTip(from, item.needsTarget ? "你" : "所有人", item);
      return;
    } else if (action === "emote") {
      const speaker = current.others[0];
      if (speaker) sendBubble(speaker.name, QUICK_MESSAGES[Math.floor(Math.random() * QUICK_MESSAGES.length)]);
      else showNotice("目前沒有其他玩家可以發話");
      return;
    } else if (action === "transfer") {
      hostTransfer();
      return;
    } else if (action === "offline") {
      toggleOffline();
      return;
    } else if (action === "round" || action === "final") {
      openResults(action === "final" ? "game" : "round");
      return;
    } else if (action === "phase") {
      if (current.phase === "waiting") startGame(); else stopGame();
      return;
    } else if (action === "turn" && current.phase === "playing") {
      nextTurn();
    } else if (action === "dir" && current.phase === "playing") {
      current.direction *= -1;
    } else if (action === "host" && !current.meIsHost) {
      current.others.forEach(player => { player.isHost = false; });
      current.meIsHost = true;
    } else if (action === "guest" && current.meIsHost) {
      if (!current.others.length) {
        current.others.push({ name: MOCK_NAMES[current.nameCursor % MOCK_NAMES.length] });
        current.nameCursor += 1;
      }
      current.others[0].isHost = true;
      current.meIsHost = false;
    }
    renderTable();
  }

  function renderHeader() {
    const { room } = current;
    const isPrivate = room.visibility === "private";
    screen.querySelector("[data-room-name]").textContent = room.name;
    const badge = screen.querySelector("[data-room-visibility]");
    badge.textContent = isPrivate ? "🔒 私人房間" : "公開房間";
    badge.classList.toggle("is-private", isPrivate);
    screen.querySelector("[data-room-code]").textContent = room.code;
    screen.querySelector("[data-room-code-center]").textContent = room.code;
    syncAudioLabel();
  }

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
    url.searchParams.set("room", current.room.code);
    return url.toString();
  }

  function shareLink(button) {
    const link = getInviteLink();
    const data = { title: `加入「${current.room.name}」`, text: `來玩 UNO！房間代碼 ${current.room.code}`, url: link };

    if (navigator.share) {
      navigator.share(data).catch(() => { /* 使用者取消分享 */ });
    } else {
      copyText(link, () => flash(button, "連結已複製"));
    }
  }

  function handleClick(event) {
    const target = event.target;

    if (handleOverlayClick(event)) return;
    if (!target.closest("[data-emote-pop], [data-tool=\"emote\"]")) closeEmote();

    if (target.closest("[data-room-leave]")) {
      requestLeave();
    } else if (target.closest("[data-room-copy]")) {
      const button = target.closest("[data-room-copy]");
      sound.tap();
      copyText(current.room.code, () => flash(button, "已複製"));
    } else if (target.closest("[data-room-share]")) {
      sound.tap();
      shareLink(target.closest("[data-room-share]"));
    } else if (target.closest("[data-room-start]")) {
      const button = target.closest("[data-room-start]");
      if (!button.disabled) {
        sound.tap();
        startGame();
      }
    } else if (target.closest(".hand-card")) {
      const button = target.closest(".hand-card");
      if (!button.disabled && current.phase === "playing") {
        current.selectedId = current.selectedId === button.dataset.cardId ? null : button.dataset.cardId;
        screen.querySelectorAll(".hand-card").forEach(card => {
          card.classList.toggle("is-selected", card.dataset.cardId === current.selectedId);
        });
        sound.tap();
        updateGameButtons();
      }
    } else if (target.closest("[data-game-action]")) {
      const button = target.closest("[data-game-action]");
      if (!button.disabled) handleGameAction(button.dataset.gameAction, button);
    } else if (target.closest("[data-tool]")) {
      const tool = target.closest("[data-tool]").dataset.tool;
      sound.tap();
      if (tool === "emote") toggleEmote(); else openItems();
    } else if (target.closest("[data-emote-send]")) {
      sendBubble("__me", target.closest("[data-emote-send]").dataset.emoteSend);
      closeEmote();
    } else if (target.closest("[data-dev-toggle]")) {
      const toggle = target.closest("[data-dev-toggle]");
      const body = screen.querySelector("[data-dev-body]");
      body.hidden = !body.hidden;
      toggle.setAttribute("aria-expanded", String(!body.hidden));
    } else if (target.closest("[data-dev]")) {
      devAction(target.closest("[data-dev]").dataset.dev);
    } else if (target.closest("[data-room-audio]")) {
      const lobbyButton = document.querySelector('[data-audio="sfx"]');
      if (lobbyButton) lobbyButton.click();
    }
  }

  // ---------- 階段 4：彈窗、面板、提示（全部是畫面展示） ----------
  let lastFocus = null;
  let overlayDismissible = true;
  let tipTimer = null;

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
    if (!screen) return;
    const backdrop = screen.querySelector("[data-ov]");
    if (backdrop.hidden) return;
    backdrop.hidden = true;
    screen.querySelector("[data-ov-card]").textContent = "";
    if (lastFocus && document.contains(lastFocus)) lastFocus.focus({ preventScroll: true });
    lastFocus = null;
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
    const players = getPlayers();
    const myTurn = isMyTurn();

    if (pendingItem) {
      const list = el("div", "target-list");
      current.others.forEach((player, index) => {
        const button = el("button", "target-option");
        button.type = "button";
        button.dataset.itemTarget = player.name;
        button.dataset.itemKey = pendingItem.key;
        button.appendChild(avatarFor(player.name, index + 1));
        button.appendChild(el("span", "target-name", player.name));
        if (player.handCount !== undefined) button.appendChild(el("span", "target-meta", `${player.handCount} 張`));
        list.appendChild(button);
      });
      const actions = el("div", "ov-actions");
      actions.appendChild(overlayButton("返回道具", "is-ghost", { itemsBack: "" }));
      showOverlay([overlayHead("ITEM", `「${pendingItem.name}」要對誰使用？`, pendingItem.desc), list, actions], { label: "選擇目標", className: "is-compact" });
      return;
    }

    const grid = el("div", "item-grid");
    ITEMS.forEach(item => {
      const count = current.items[item.key] || 0;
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
    const note = el("p", "ov-note", myTurn ? "選擇要使用的道具。" : `道具只能在輪到你時使用（目前輪到 ${players[current.turn] ? players[current.turn].name : "其他人"}）。`);
    showOverlay([overlayHead("ITEMS", "我的道具", "每種道具的數量會顯示在圖片右下角。"), grid, note], { label: "道具面板", className: "is-wide" });
  }

  function useItem(key, targetName) {
    const item = ITEMS.find(entry => entry.key === key);
    if (!item || !current.items[key]) return;
    current.items[key] -= 1;
    closeOverlay();
    sound.success();
    showItemTip(current.playerName, targetName || (item.needsTarget ? "對手" : "所有人"), item, true);
    renderGame(getPlayers());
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

  function sendBubble(key, text) {
    const old = current.bubbles[key];
    if (old) window.clearTimeout(old.timer);
    const timer = window.setTimeout(() => {
      delete current.bubbles[key];
      applyBubbles();
    }, 2800);
    current.bubbles[key] = { text, timer };
    applyBubbles();
    sound.tap();
  }

  function applyBubbles() {
    if (!screen || !current) return;
    screen.querySelectorAll(".seat").forEach(seat => {
      const existing = seat.querySelector(".seat-bubble");
      if (existing) existing.remove();
      const bubble = current.bubbles[seat.dataset.key];
      if (!bubble) return;
      const isEmoji = EMOJIS.includes(bubble.text);
      seat.appendChild(el("div", `seat-bubble${isEmoji ? " is-emoji" : ""}`, bubble.text));
    });
  }

  // 4. 離開確認
  function requestLeave() {
    const hasOthers = current.others.length > 0;
    if (!hasOthers && current.phase === "waiting") {
      leave();
      return;
    }

    let intro = `確定要離開「${current.room.name}」嗎？`;
    const nextHost = current.others.find(player => !player.isHost);
    if (current.phase === "playing") intro = "遊戲還在進行中，現在離開會被視為棄權，這一局無法再加入。";
    else if (current.meIsHost && nextHost) intro = `你是房主，離開後房主會移交給「${nextHost.name}」。`;

    const actions = el("div", "ov-actions");
    actions.appendChild(overlayButton("留下來", "is-ghost", { ovClose: "" }));
    actions.appendChild(overlayButton("離開房間", "is-danger", { confirmLeave: "" }));
    showOverlay([overlayHead("LEAVE", "要離開房間嗎？", intro), actions], { label: "離開房間確認", className: "is-compact" });
  }

  // 5. 房主移交提示
  function hostTransfer() {
    if (current.meIsHost) {
      if (!current.others.length) {
        current.others.push({ name: MOCK_NAMES[current.nameCursor % MOCK_NAMES.length], handCount: 7 });
        current.nameCursor += 1;
      }
      const next = current.others[0];
      current.others.forEach(player => { player.isHost = false; });
      next.isHost = true;
      current.meIsHost = false;
      renderTable();
      openHostNotice("away", next.name);
    } else {
      const old = current.others.find(player => player.isHost);
      current.others.forEach(player => { player.isHost = false; });
      current.meIsHost = true;
      renderTable();
      openHostNotice("you", old ? old.name : "");
    }
  }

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

  // 6. 玩家斷線提示
  function toggleOffline() {
    const target = current.others[0];
    if (!target) {
      showNotice("目前沒有其他玩家可以模擬斷線");
      return;
    }
    target.offline = !target.offline;
    renderTable();
    showNotice(target.offline ? `${target.name} 斷線了，等待重新連線…` : `${target.name} 已重新連線`);
    if (target.offline) sound.error(); else sound.success();
  }

  // 7. 回合／遊戲結算
  function openResults(kind) {
    const players = getPlayers();
    const me = players[players.length - 1];
    const others = players.slice(0, -1);
    const isGame = kind === "game";
    const order = isGame || !others.length ? [me, ...others] : [others[0], me, ...others.slice(1)];
    const winner = order[0];

    const children = [];
    const title = isGame ? (winner.isMe ? "你贏得了這場遊戲！" : `${winner.name} 贏得了這場遊戲`) : `${winner.isMe ? "你" : winner.name} 先出完牌了！`;
    children.push(overlayHead(isGame ? "GAME OVER" : "ROUND 1", isGame ? "遊戲結束" : "本回合結束", title));

    if (isGame) {
      const podium = el("div", "podium");
      const slots = [order[1], order[0], order[2]];
      const places = [2, 1, 3];
      slots.forEach((player, index) => {
        if (!player) return;
        const slot = el("div", `podium-slot place-${places[index]}`);
        if (places[index] === 1) slot.appendChild(el("span", "podium-crown", "♛"));
        slot.appendChild(avatarFor(player.name, players.indexOf(player) + (player.isMe ? 0 : 1), "is-big"));
        slot.appendChild(el("div", "podium-name", player.isMe ? `${player.name}（你）` : player.name));
        slot.appendChild(el("div", "podium-step", String(places[index])));
        podium.appendChild(slot);
      });
      children.push(podium);
    }

    const table = el("div", "rank-table");
    const header = el("div", "rank-row is-head");
    ["名次", "玩家", isGame ? "回合勝場" : "剩牌", isGame ? "總分" : "本回合 / 總分"].forEach(label => header.appendChild(el("span", "", label)));
    table.appendChild(header);
    order.forEach((player, index) => {
      const row = el("div", "rank-row");
      if (player.isMe) row.classList.add("is-me");
      row.appendChild(el("span", "rank-pos", String(index + 1)));
      const who = el("span", "rank-who");
      who.appendChild(avatarFor(player.name, player.isMe ? 0 : players.indexOf(player) + 1));
      who.appendChild(el("b", "", player.isMe ? `${player.name}（你）` : player.name));
      row.appendChild(who);
      const total = MOCK_TOTALS[index % MOCK_TOTALS.length];
      if (isGame) {
        row.appendChild(el("span", "", `${MOCK_WINS[index % MOCK_WINS.length]} 勝`));
        row.appendChild(el("span", "rank-score", `${total}`));
      } else {
        const cards = index === 0 ? 0 : (player.isMe ? current.hand.length : (player.handCount || 5));
        row.appendChild(el("span", "", index === 0 ? "出完" : `${cards} 張`));
        row.appendChild(el("span", "rank-score", index === 0 ? `+85 / ${total}` : `0 / ${total}`));
      }
      table.appendChild(row);
    });
    children.push(table);

    const actions = el("div", "ov-actions is-stack");
    if (isGame) {
      const again = overlayButton(current.meIsHost ? "再來一局" : "等待房主再來一局…", "is-primary", { resultAgain: "" });
      again.disabled = !current.meIsHost;
      actions.appendChild(again);
    } else {
      actions.appendChild(overlayButton("下一回合", "is-primary", { resultNext: "" }));
      actions.appendChild(el("p", "ov-note", "5 秒後自動開始下一回合（畫面展示）"));
    }
    actions.appendChild(overlayButton("回大廳", "is-ghost", { resultLobby: "" }));
    children.push(actions);

    showOverlay(children, { dismissible: false, label: isGame ? "遊戲結算" : "回合結算", className: "is-wide is-results" });
    sound.success();
  }

  function handleGameAction(action, button) {
    sound.tap();
    if (action === "play") {
      const card = current.hand.find(entry => entry.id === current.selectedId);
      if (card && card.face.startsWith("wild")) {
        openColorPicker(card.label);
        return;
      }
    } else if (action === "uno") {
      sendBubble("__me", "UNO!");
      return;
    }
    showNotice(`「${button.textContent.trim()}」目前只是畫面展示，之後才會接上遊戲。`);
  }

  function handleOverlayClick(event) {
    const target = event.target;
    const backdrop = screen.querySelector("[data-ov]");

    if (target === backdrop) {
      if (overlayDismissible) closeOverlay();
      return true;
    }
    if (target.closest("[data-ov-close]")) {
      closeOverlay();
    } else if (target.closest("[data-pick-color]")) {
      const color = target.closest("[data-pick-color]").dataset.pickColor;
      current.currentColor = color;
      closeOverlay();
      sound.success();
      renderGame(getPlayers());
      showNotice(`你選了${COLOR_NAMES[color]}（畫面展示）`);
    } else if (target.closest("[data-use-item]")) {
      const item = ITEMS.find(entry => entry.key === target.closest("[data-use-item]").dataset.useItem);
      sound.tap();
      if (item.needsTarget) openItems(item); else useItem(item.key);
    } else if (target.closest("[data-item-target]")) {
      const button = target.closest("[data-item-target]");
      useItem(button.dataset.itemKey, button.dataset.itemTarget);
    } else if (target.closest("[data-items-back]")) {
      openItems();
    } else if (target.closest("[data-confirm-leave]")) {
      closeOverlay();
      leave();
    } else if (target.closest("[data-result-again]")) {
      closeOverlay();
      stopGame();
    } else if (target.closest("[data-result-next]")) {
      closeOverlay();
      nextTurn();
      renderTable();
    } else if (target.closest("[data-result-lobby]")) {
      closeOverlay();
      leave();
    } else {
      return false;
    }
    return true;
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
      buildEmotePop();
    }

    current = {
      room,
      playerName: options.playerName || "派對玩家",
      onLeave: options.onLeave,
      ...buildMockState(room, Boolean(options.isHost))
    };

    renderHeader();
    renderTable();
    screen.hidden = false;
    layoutHand();
    document.addEventListener("keydown", handleKeydown);
    document.body.classList.add("is-in-room");
    window.scrollTo(0, 0);
    const leaveButton = screen.querySelector("[data-room-leave]");
    if (leaveButton) leaveButton.focus({ preventScroll: true });
  }

  function leave() {
    if (!screen || screen.hidden) return;
    const onLeave = current && current.onLeave;
    Object.values(current ? current.bubbles : {}).forEach(bubble => window.clearTimeout(bubble.timer));
    window.clearTimeout(tipTimer);
    screen.querySelector("[data-item-tip]").hidden = true;
    closeOverlay();
    closeEmote();
    document.removeEventListener("keydown", handleKeydown);
    screen.hidden = true;
    document.body.classList.remove("is-in-room");
    current = null;
    sound.close();
    if (typeof onLeave === "function") onLeave();
  }

  window.UnoRoom = { enter, leave };
})();
