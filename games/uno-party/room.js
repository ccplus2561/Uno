(() => {
  "use strict";

  // 房間／牌桌畫面（階段 1：只做畫面，使用假資料，不含遊戲與連線邏輯）
  const AVATAR_COLORS = ["red", "teal", "yellow", "green"];
  const MOCK_NAMES = ["阿藍", "綠茶", "小紅", "米米", "阿哲", "小夏", "大熊", "琪琪", "阿宏"];
  const MOCK_HAND = ["num7_red", "skip_blue", "plus2_yellow", "num3_green", "reverse_red", "wild", "num5_blue"];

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
    return { others, meIsHost: isHost, nameCursor: others.length };
  }

  function getPlayers() {
    const me = { name: current.playerName, isMe: true, isHost: current.meIsHost };
    return [...current.others, me];
  }

  function getHostName() {
    const host = getPlayers().find(player => player.isHost);
    return host ? host.name : "";
  }

  function createSeat(player, colorIndex, extraClass) {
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
      </div>

      <div class="room-hand" aria-label="你的手牌（預覽）">
        <div class="hand-caption">遊戲開始後會在這裡發牌</div>
        <div class="hand-fan" data-room-hand aria-hidden="true"></div>
      </div>

      <footer class="room-actions">
        <div class="waiting-actions" data-room-waiting>
          <button class="room-action is-start" type="button" data-room-start></button>
          <p class="start-hint" data-room-start-hint></p>
        </div>
        <div class="game-actions" data-room-game hidden>
          <button class="room-action" type="button" disabled>抽牌</button>
          <button class="room-action is-uno" type="button" disabled>UNO!</button>
          <button class="room-action" type="button" disabled>表情</button>
        </div>
      </footer>

      <div class="room-notice" data-room-notice role="status" hidden></div>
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
        </div>
      </div>`;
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

    const { room } = current;
    const players = getPlayers();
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
    screen.querySelector("[data-room-hint]").textContent = `還差 ${Math.max(0, room.maxPlayers - count)} 位玩家 ・ 目前 ${count} / ${room.maxPlayers}`;
    screen.querySelector("[data-room-host]").textContent = `房主：${getHostName()}`;
    renderStartArea(count);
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
    panel.querySelector('[data-dev="remove"]').disabled = !current.others.some(player => !player.isHost);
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

  function devAction(action) {
    const { room } = current;
    if (action === "add" && getPlayers().length < room.maxPlayers) {
      const name = MOCK_NAMES[current.nameCursor % MOCK_NAMES.length];
      current.nameCursor += 1;
      current.others.push({ name, justJoined: true });
      sound.success();
      showNotice(`${name} 加入了房間`);
    } else if (action === "remove") {
      for (let i = current.others.length - 1; i >= 0; i -= 1) {
        if (!current.others[i].isHost) {
          const [gone] = current.others.splice(i, 1);
          sound.close();
          showNotice(`${gone.name} 離開了房間`);
          break;
        }
      }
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

    if (target.closest("[data-room-leave]")) {
      leave();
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
        showNotice("開始遊戲的牌桌畫面將在下一階段製作（目前只是畫面展示）。");
      }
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
      playerName: options.playerName || "派對玩家",
      onLeave: options.onLeave,
      ...buildMockState(room, Boolean(options.isHost))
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
