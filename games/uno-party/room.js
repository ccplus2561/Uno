(() => {
  "use strict";

  // 房間／牌桌畫面（階段 1：只做畫面，使用假資料，不含遊戲與連線邏輯）
  const AVATAR_COLORS = ["red", "teal", "yellow", "green"];
  const MOCK_NAMES = ["阿藍", "綠茶", "小紅", "米米", "阿哲", "小夏", "大熊", "琪琪", "阿宏"];
  const MOCK_HAND = ["num7_red", "skip_blue", "plus2_yellow", "num3_green", "reverse_red", "wild", "num5_blue"];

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

  // 假資料：房主在第一位，加入他人房間時補上一些假玩家，自己放最後
  function buildMockPlayers(room, isHost, playerName) {
    const me = { name: playerName, isMe: true, isHost };
    if (isHost) return [me];

    const players = [{ name: room.host || "房主", isHost: true }];
    const others = Math.max(0, Math.min(room.players, room.maxPlayers - 1) - 1);
    for (let i = 0; i < others; i += 1) players.push({ name: MOCK_NAMES[i % MOCK_NAMES.length] });
    players.push(me);
    return players;
  }

  function createSeat(player, colorIndex, extraClass) {
    const seat = el("div", `seat ${extraClass || ""}`.trim());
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
              <div class="pile"><div class="pile-slot draw-pile" aria-hidden="true"><img src="assets/card_back.svg" alt=""><img src="assets/card_back.svg" alt=""><img src="assets/card_back.svg" alt=""></div>牌堆</div>
              <div class="direction-ring" title="出牌方向" aria-label="出牌方向：順時針">↻</div>
              <div class="pile"><div class="pile-slot discard-slot" aria-hidden="true">✦</div>棄牌堆 <span class="color-dot" aria-hidden="true"></span></div>
            </div>
            <div class="table-status" role="status"><span data-room-status></span><span class="dots" aria-hidden="true"><span>.</span><span>.</span><span>.</span></span><small data-room-hint></small></div>
          </div>
        </div>
      </div>

      <div class="room-hand" aria-label="你的手牌（預覽）">
        <div class="hand-caption">遊戲開始後會在這裡發牌</div>
        <div class="hand-fan" data-room-hand aria-hidden="true"></div>
      </div>

      <footer class="room-actions">
        <button class="room-action" type="button" disabled>抽牌</button>
        <button class="room-action is-uno" type="button" disabled>UNO!</button>
        <button class="room-action" type="button" disabled>表情</button>
      </footer>`;
    return root;
  }

  function renderHand() {
    const hand = screen.querySelector("[data-room-hand]");
    hand.textContent = "";
    const mid = (MOCK_HAND.length - 1) / 2;
    MOCK_HAND.forEach((face, index) => {
      const card = el("div", "hand-card");
      const offset = index - mid;
      card.style.setProperty("--rot", `${offset * 5}deg`);
      card.style.setProperty("--lift", `${Math.abs(offset) * Math.abs(offset) * 2}px`);
      const img = el("img");
      img.src = `assets/${face}.svg`;
      img.alt = "";
      card.appendChild(img);
      hand.appendChild(card);
    });
  }

  function renderTable() {
    const table = screen.querySelector("[data-room-table]");
    table.querySelectorAll(".seat").forEach(node => node.remove());

    const { room, players } = current;
    const me = players.find(player => player.isMe);
    const others = players.filter(player => !player.isMe);
    const otherSlots = Math.max(1, room.maxPlayers - 1);

    // 其他座位：沿牌桌上半圈均分
    for (let i = 0; i < otherSlots; i += 1) {
      const player = others[i] || null;
      const seat = createSeat(player, i + 1);
      const angle = otherSlots === 1 ? 270 : 190 + i * (160 / (otherSlots - 1));
      const rad = angle * Math.PI / 180;
      seat.style.left = `${50 + 44 * Math.cos(rad)}%`;
      seat.style.top = `${46 + 40 * Math.sin(rad)}%`;
      table.appendChild(seat);
    }

    table.appendChild(createSeat(me, 0, "seat-me-slot"));

    const count = players.length;
    screen.querySelector("[data-room-count]").textContent = `${count} / ${room.maxPlayers}`;
    screen.querySelector("[data-room-status]").textContent = count >= room.maxPlayers ? "人數已滿" : "等待玩家加入";
    screen.querySelector("[data-room-hint]").textContent = `分享代碼 ${room.code} 給朋友即可加入`;
  }

  function renderHeader() {
    const { room } = current;
    const isPrivate = room.visibility === "private";
    screen.querySelector("[data-room-name]").textContent = room.name;
    const badge = screen.querySelector("[data-room-visibility]");
    badge.textContent = isPrivate ? "🔒 私人房間" : "公開房間";
    badge.classList.toggle("is-private", isPrivate);
    screen.querySelector("[data-room-host]").textContent = `房主：${room.host}`;
    screen.querySelector("[data-room-code]").textContent = room.code;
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

  function copyCode() {
    const button = screen.querySelector("[data-room-copy]");
    const done = () => {
      button.textContent = "已複製";
      button.classList.add("is-done");
      window.clearTimeout(copyTimer);
      copyTimer = window.setTimeout(() => {
        button.textContent = "複製";
        button.classList.remove("is-done");
      }, 1600);
    };

    const fallback = () => {
      const input = el("input");
      input.value = current.room.code;
      document.body.appendChild(input);
      input.select();
      try { document.execCommand("copy"); done(); } catch (error) { /* 無法複製時維持原狀 */ }
      input.remove();
    };

    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(current.room.code).then(done, fallback);
    } else {
      fallback();
    }
  }

  function handleClick(event) {
    if (event.target.closest("[data-room-leave]")) {
      leave();
    } else if (event.target.closest("[data-room-copy]")) {
      sound.tap();
      copyCode();
    } else if (event.target.closest("[data-room-audio]")) {
      const lobbyButton = document.querySelector('[data-audio="sfx"]');
      if (lobbyButton) lobbyButton.click();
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
      renderHand();
    }

    current = {
      room,
      isHost: Boolean(options.isHost),
      onLeave: options.onLeave,
      players: buildMockPlayers(room, Boolean(options.isHost), options.playerName || "派對玩家")
    };

    renderHeader();
    renderTable();
    screen.hidden = false;
    document.body.classList.add("is-in-room");
    window.scrollTo(0, 0);
    const leaveButton = screen.querySelector("[data-room-leave]");
    if (leaveButton) leaveButton.focus({ preventScroll: true });
  }

  function leave() {
    if (!screen || screen.hidden) return;
    const onLeave = current && current.onLeave;
    screen.hidden = true;
    document.body.classList.remove("is-in-room");
    current = null;
    sound.close();
    if (typeof onLeave === "function") onLeave();
  }

  window.UnoRoom = { enter, leave };
})();
