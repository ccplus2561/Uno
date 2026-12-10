(() => {
  "use strict";

  // ================================
  // 設定常數
  // ================================
  const GAME_ID = "uno-party";
  const STORAGE_KEY = `${GAME_ID}:lobby-preferences:v1`;
  const DEFAULT_PLAYER_NAME = "派對玩家";
  const ROOM_CODE_LENGTH = 6;
  const ROOM_CODE_CHARACTERS = "0123456789";
  const DEFAULT_MAX_PLAYERS = 6;

  const ROOM_VISIBILITY = Object.freeze({
    public: { label: "公開房間", badgeClass: "", icon: "globe" },
    private: { label: "私人房間", badgeClass: "private", icon: "lock" }
  });

  const ROOM_THEMES = Object.freeze([
    { name: "red", art: "assets/plus2_red.svg" },
    { name: "teal", art: "assets/reverse_blue.svg" },
    { name: "yellow", art: "assets/num7_yellow.svg" },
    { name: "green", art: "assets/skip_green.svg" }
  ]);

  // 隨機房間卡片：所有有顏色的牌（數字、+2、迴轉、跳過）加上兩張萬用牌
  const CARD_COLOR_THEME = Object.freeze({ red: "red", blue: "teal", yellow: "yellow", green: "green" });
  const CARD_POOL = Object.freeze((() => {
    const cards = [];
    const faces = ["num0", "num1", "num2", "num3", "num4", "num5", "num6", "num7", "num8", "num9", "plus2", "reverse", "skip"];

    Object.keys(CARD_COLOR_THEME).forEach(color => {
      faces.forEach(face => {
        cards.push({ name: CARD_COLOR_THEME[color], art: `assets/${face}_${color}.svg` });
      });
    });

    cards.push({ name: "red", art: "assets/wild.svg" });
    cards.push({ name: "teal", art: "assets/wild_draw4.svg" });
    return cards;
  })());

  const DEFAULT_ROOMS = Object.freeze([
    {
      id: "demo-room-01",
      name: "今晚不准放水",
      code: "UNO728",
      host: "小紅",
      players: 3,
      maxPlayers: 6,
      visibility: "public",
      themeIndex: 0
    },
    {
      id: "demo-room-02",
      name: "下班來一局！",
      code: "PLAY52",
      host: "阿藍",
      players: 2,
      maxPlayers: 4,
      visibility: "public",
      themeIndex: 1
    },
    {
      id: "demo-room-03",
      name: "週末好友俱樂部",
      code: "PARTY8",
      host: "綠茶",
      players: 5,
      maxPlayers: 8,
      visibility: "private",
      password: "1234",
      themeIndex: 2
    }
  ]);

  // ================================
  // DOM
  // ================================
  const $ = id => document.getElementById(id);

  const dom = {
    roomList: $("room-list"),
    roomCount: $("room-count"),
    roomSearch: $("room-search-input"),
    lobbyContent: document.querySelector(".lobby-content"),
    homeNav: document.querySelector("[data-show-home].top-nav, .top-nav [data-show-home]"),
    roomsNav: document.querySelector(".top-nav [data-show-rooms]"),
    modalBackdrop: $("modal-backdrop"),
    createModal: $("create-modal"),
    joinModal: $("join-modal"),
    createRoomForm: $("create-room-form"),
    joinRoomForm: $("join-room-form"),
    createRoomName: $("create-room-name"),
    createRoomId: $("create-room-id"),
    createRoomPassword: $("create-room-password"),
    createCardPreview: $("create-room-card-preview"),
    createCardPreviewImage: $("create-room-card-image"),
    passwordModal: $("password-modal"),
    passwordForm: $("join-password-form"),
    passwordInput: $("join-room-password"),
    passwordIntro: $("password-modal-intro"),
    joinRoomCode: $("join-room-code"),
    quickJoinForm: $("quick-join-form"),
    quickRoomCode: $("quick-room-code"),
    audioButton: document.querySelector('[data-audio="sfx"]'),
    toast: $("toast"),
    toastMessage: $("toast-message")
  };

  // ================================
  // 狀態
  // ================================
  const state = {
    rooms: [],
    roomQuery: "",
    currentView: "home",
    activeModal: null,
    pendingRoomCode: null,
    pendingCard: null,
    playerName: DEFAULT_PLAYER_NAME,
    sfxEnabled: true,
    hostAudioMuted: false,
    hostSfxEnabled: true,
    isPaused: false,
    toastTimer: null
  };

  const sound = new Proxy({}, {
    get(target, methodName) {
      return (...args) => {
        try {
          const audioApi = window.GameAudio;
          const method = audioApi && audioApi[methodName];

          if (typeof method === "function") {
            return method.apply(audioApi, args);
          }
        } catch (error) {
          return undefined;
        }

        return undefined;
      };
    }
  });

  // ================================
  // 本機儲存
  // ================================
  function loadPreferences() {
    try {
      const rawPreferences = window.localStorage.getItem(STORAGE_KEY);

      if (!rawPreferences) {
        return {};
      }

      const preferences = JSON.parse(rawPreferences);
      return preferences && typeof preferences === "object" ? preferences : {};
    } catch (error) {
      return {};
    }
  }

  function savePreferences() {
    try {
      const preferences = {
        playerName: state.playerName,
        sfxEnabled: state.sfxEnabled
      };

      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences));
    } catch (error) {
      // Private browsing or storage restrictions should not affect the lobby.
    }
  }

  function savePlayerName(name) {
    const normalizedName = String(name || "").trim().slice(0, 16);
    state.playerName = normalizedName || DEFAULT_PLAYER_NAME;
    savePreferences();
  }

  // ================================
  // 大廳整合
  // ================================
  function getMiniHubPreferences() {
    if (window.parent === window) {
      return null;
    }

    try {
      const preferenceReader = window.parent.MiniHubPrefs;

      if (typeof preferenceReader !== "function") {
        return null;
      }

      const preferences = preferenceReader();
      return preferences && typeof preferences === "object" ? preferences : null;
    } catch (error) {
      return null;
    }
  }

  function syncAudioPreferences() {
    const hostPreferences = getMiniHubPreferences();
    state.hostAudioMuted = Boolean(hostPreferences && hostPreferences.mute);
    state.hostSfxEnabled = !hostPreferences || hostPreferences.sfx !== false;

    const audioAllowed = state.sfxEnabled && !state.hostAudioMuted && state.hostSfxEnabled;
    sound.setEnabled(audioAllowed);
    updateAudioButton(audioAllowed);
  }

  function pause() {
    state.isPaused = true;
    document.body.classList.add("is-paused");
    closeModal(false);
  }

  window.MiniHubPause = pause;

  // ================================
  // HUD
  // ================================
  function updateRoomCount(count) {
    dom.roomCount.textContent = String(count).padStart(2, "0");
  }

  function showRoomBrowser(focusSearch = true) {
    state.currentView = "rooms";
    document.body.classList.add("is-room-browser");

    if (dom.homeNav) {
      dom.homeNav.classList.remove("is-current");
    }

    if (dom.roomsNav) {
      dom.roomsNav.classList.add("is-current");
    }

    // 電腦版是一頁不捲動的版面，捲動會把頂部導覽列推出畫面，所以回到頂端即可
    if (window.matchMedia("(min-width: 981px)").matches) {
      window.scrollTo(0, 0);
      document.documentElement.scrollTop = 0;
    } else {
      dom.lobbyContent.scrollIntoView({ behavior: "smooth", block: "start" });
    }

    if (focusSearch) {
      dom.roomSearch.focus({ preventScroll: true });
    }
  }

  function showHome() {
    state.currentView = "home";
    document.body.classList.remove("is-room-browser");

    if (dom.homeNav) {
      dom.homeNav.classList.add("is-current");
    }

    if (dom.roomsNav) {
      dom.roomsNav.classList.remove("is-current");
    }

    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function updateAudioButton(isEnabled) {
    if (!dom.audioButton) {
      return;
    }

    dom.audioButton.setAttribute("aria-pressed", String(isEnabled));
    dom.audioButton.setAttribute("aria-label", isEnabled ? "關閉音效" : "開啟音效");
    dom.audioButton.title = isEnabled ? "關閉音效" : "開啟音效";

    const label = dom.audioButton.querySelector(".audio-label");

    if (label) {
      label.textContent = isEnabled ? "音效開啟" : "音效關閉";
    }
  }

  function showToast(message, type = "success") {
    if (state.toastTimer) {
      window.clearTimeout(state.toastTimer);
    }

    dom.toastMessage.textContent = message;
    dom.toast.dataset.type = type;
    dom.toast.hidden = false;
    state.toastTimer = window.setTimeout(() => {
      dom.toast.hidden = true;
      state.toastTimer = null;
    }, 3600);
  }

  // ================================
  // 遊戲流程（目前為大廳介面展示）
  // ================================
  function createRoomCode() {
    let code = "";

    for (let index = 0; index < ROOM_CODE_LENGTH; index += 1) {
      const randomIndex = Math.floor(Math.random() * ROOM_CODE_CHARACTERS.length);
      code += ROOM_CODE_CHARACTERS[randomIndex];
    }

    return code;
  }

  function getUniqueRoomCode() {
    let code = createRoomCode();

    while (state.rooms.some(room => room.code === code)) {
      code = createRoomCode();
    }

    return code;
  }

  function getRoomTheme(room) {
    return room.theme || ROOM_THEMES[room.themeIndex % ROOM_THEMES.length];
  }

  function isCardUsed(card) {
    return state.rooms.some(room => getRoomTheme(room).art === card.art);
  }

  function getUniqueRoomCard() {
    const available = CARD_POOL.filter(card => !isCardUsed(card));
    const pool = available.length > 0 ? available : CARD_POOL;
    return pool[Math.floor(Math.random() * pool.length)];
  }

  function renderCreateCardPreview(card) {
    dom.createCardPreview.className = `head-card ${card.name}`;
    dom.createCardPreviewImage.src = card.art;
  }

  function createRoom(form) {
    if (state.isPaused) {
      return;
    }

    const formData = new FormData(form);
    const roomName = String(formData.get("roomName") || "").trim();
    const password = String(formData.get("roomPassword") || "").trim();
    let code = String(formData.get("roomId") || "").trim();

    if (!roomName) {
      showToast("請先填寫房間名稱。", "error");
      sound.error();
      return;
    }

    if (!/^\d{6}$/.test(code) || findRoomByCode(code)) {
      code = getUniqueRoomCode();
    }

    // 卡片若在開啟視窗後被其他房間佔用，重新抽一張不重複的
    const card = state.pendingCard && !isCardUsed(state.pendingCard) ? state.pendingCard : getUniqueRoomCard();

    // 有密碼＝私人房間，沒有密碼＝公開房間
    const visibility = password ? "private" : "public";

    const room = {
      id: `local-room-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      name: roomName,
      code,
      host: state.playerName,
      players: 1,
      maxPlayers: DEFAULT_MAX_PLAYERS,
      visibility,
      password,
      theme: card
    };

    state.rooms.unshift(room);
    renderRooms();
    closeModal(false);
    showRoomBrowser(false);
    dom.createRoomForm.reset();
    sound.success();
    enterRoom(room, true, `${visibility === "private" ? "私人" : "公開"}房間已建立！房間ID：${room.code}。`);
  }

  // 進入房間／牌桌畫面；若畫面檔案不存在則退回提示訊息
  function enterRoom(room, isHost, fallbackMessage) {
    if (window.UnoRoom && typeof window.UnoRoom.enter === "function") {
      window.UnoRoom.enter(room, {
        isHost,
        playerName: state.playerName,
        onLeave: () => showRoomBrowser(false)
      });
      return;
    }

    showToast(fallbackMessage);
  }

  function findRoomByCode(code) {
    return state.rooms.find(room => room.code === code) || null;
  }

  function joinRoom(code, enteredPassword) {
    if (state.isPaused) {
      return;
    }

    const normalizedCode = String(code || "").trim().toUpperCase();

    if (!normalizedCode) {
      showToast("請輸入房間代碼。", "error");
      sound.error();
      return;
    }

    const room = findRoomByCode(normalizedCode);

    if (!room) {
      showToast("目前展示清單中找不到這組代碼，請確認後再試一次。", "error");
      sound.error();
      return;
    }

    if (room.players >= room.maxPlayers) {
      showToast("這個房間已滿，試試其他房間吧。", "error");
      sound.error();
      return;
    }

    // 房間有密碼：彈出密碼視窗，驗證通過才加入
    if (room.password && enteredPassword === undefined) {
      openModal("password", room.code);
      return;
    }

    if (room.password && String(enteredPassword).trim() !== room.password) {
      dom.passwordInput.value = "";
      dom.passwordInput.focus();
      showToast("密碼錯誤，請再試一次。", "error");
      sound.error();
      return;
    }

    closeModal(false);
    sound.success();
    enterRoom(room, false, `找到「${room.name}」了！多人連線功能尚未開放，這裡先展示加入流程。`);
  }

  function openModal(modalName, roomCode = "") {
    if (state.isPaused) {
      return;
    }

    state.activeModal = modalName;
    dom.modalBackdrop.hidden = false;
    dom.createModal.hidden = modalName !== "create";
    dom.joinModal.hidden = modalName !== "join";
    dom.passwordModal.hidden = modalName !== "password";

    if (modalName === "create") {
      dom.createRoomName.value = "";
      dom.createRoomPassword.value = "";
      dom.createRoomId.value = getUniqueRoomCode();
      state.pendingCard = getUniqueRoomCard();
      renderCreateCardPreview(state.pendingCard);
    }

    if (modalName === "join") {
      dom.joinRoomCode.value = roomCode;
    }

    if (modalName === "password") {
      state.pendingRoomCode = roomCode;
      dom.passwordInput.value = "";
      const room = findRoomByCode(roomCode);
      dom.passwordIntro.textContent = room ? `「${room.name}」需要密碼才能加入。` : "請輸入房間密碼才能加入。";
      setTimeout(() => dom.passwordInput.focus(), 0);
    }

    sound.open();
  }

  function closeModal(playSound = true) {
    if (!state.activeModal) {
      return;
    }

    state.activeModal = null;
    state.pendingRoomCode = null;
    state.pendingCard = null;
    dom.modalBackdrop.hidden = true;
    dom.createModal.hidden = true;
    dom.joinModal.hidden = true;
    dom.passwordModal.hidden = true;

    if (playSound) {
      sound.close();
    }
  }

  function pauseLobby() {
    pause();
  }

  // ================================
  // 繪製
  // ================================
  function makeElement(tagName, className, text) {
    const element = document.createElement(tagName);

    if (className) {
      element.className = className;
    }

    if (typeof text === "string") {
      element.textContent = text;
    }

    return element;
  }

  function createRoomArt(room, theme) {
    const wrapper = makeElement("div", `room-art ${theme.name}`);
    const image = document.createElement("img");
    image.src = theme.art;
    image.alt = "";
    image.loading = "lazy";
    wrapper.append(image);
    return wrapper;
  }

  function createRoomMeta(room) {
    const meta = makeElement("div", "room-meta");
    const players = makeElement("span", "", `♟ ${room.players} 人`);
    const roomId = makeElement("span", "room-id", `ID ${room.code}`);

    meta.append(players, roomId);
    return meta;
  }

  function createRoomCard(room, index) {
    const theme = getRoomTheme(room);
    const visibility = ROOM_VISIBILITY[room.visibility] || ROOM_VISIBILITY.public;
    const card = makeElement("article", "room-card");
    const info = makeElement("div", "room-info");
    const nameLine = makeElement("div", "room-name-line");
    const name = makeElement("strong", "room-name", room.name);
    const badge = makeElement("span", `room-badge ${visibility.badgeClass}`, visibility.label);
    const button = makeElement("button", "room-join-button", "加入房間");

    const art = createRoomArt(room, theme);

    card.dataset.roomId = room.id;
    card.classList.add(theme.name);
    art.append(badge);
    nameLine.append(name);
    info.append(nameLine, createRoomMeta(room));
    button.type = "button";
    button.dataset.joinCode = room.code;
    button.disabled = room.players >= room.maxPlayers;
    button.setAttribute("aria-label", `加入房間 ${room.name}`);

    card.append(art, info, button);
    return card;
  }

  function getVisibleRooms() {
    const query = state.roomQuery.trim().toLocaleLowerCase();

    if (!query) {
      return state.rooms;
    }

    return state.rooms.filter(room => {
      const searchableText = `${room.name} ${room.code}`.toLocaleLowerCase();
      return searchableText.includes(query);
    });
  }

  function renderRooms() {
    const visibleRooms = getVisibleRooms();
    dom.roomList.replaceChildren();

    if (visibleRooms.length === 0) {
      const message = state.rooms.length === 0
        ? "目前沒有可加入的房間，創建一間邀請好友吧！"
        : "找不到符合條件的房間，試試其他名稱或代碼。";
      dom.roomList.append(makeElement("div", "empty-rooms", message));
    } else {
      visibleRooms.forEach((room, index) => {
        dom.roomList.append(createRoomCard(room, index));
      });
    }

    updateRoomCount(visibleRooms.length);
  }

  // ================================
  // 輸入
  // ================================
  function handleOpenModalClick(event) {
    const trigger = event.target.closest("[data-open-modal]");

    if (!trigger) {
      return false;
    }

    event.preventDefault();
    openModal(trigger.dataset.openModal);
    sound.tap();
    return true;
  }

  function handleCloseModalClick(event) {
    const trigger = event.target.closest("[data-close-modal]");

    if (!trigger) {
      return false;
    }

    closeModal();
    return true;
  }

  function handleRoomJoinClick(event) {
    const trigger = event.target.closest("[data-join-code]");

    if (!trigger) {
      return false;
    }

    openModal("join", trigger.dataset.joinCode);
    return true;
  }

  function handleShowRoomsClick(event) {
    const trigger = event.target.closest("[data-show-rooms]");

    if (!trigger) {
      return false;
    }

    event.preventDefault();
    showRoomBrowser();
    sound.tap();
    return true;
  }

  function handleShowHomeClick(event) {
    const trigger = event.target.closest("[data-show-home]");

    if (!trigger) {
      return false;
    }

    event.preventDefault();
    showHome();
    sound.tap();
    return true;
  }

  function handleRoomSearchInput(event) {
    state.roomQuery = event.currentTarget.value;
    renderRooms();
  }

  function handleAudioClick(event) {
    const trigger = event.target.closest('[data-audio="sfx"]');

    if (!trigger) {
      return false;
    }

    state.sfxEnabled = !state.sfxEnabled;
    savePreferences();
    syncAudioPreferences();

    if (state.sfxEnabled) {
      sound.tap();
    }

    return true;
  }

  function handleDocumentClick(event) {
    if (handleShowRoomsClick(event)) {
      return;
    }

    if (handleShowHomeClick(event)) {
      return;
    }

    if (handleOpenModalClick(event)) {
      return;
    }

    if (handleCloseModalClick(event)) {
      return;
    }

    if (handleRoomJoinClick(event)) {
      return;
    }

    handleAudioClick(event);

    if (event.target === dom.modalBackdrop) {
      closeModal();
    }
  }

  function handleCreateFormSubmit(event) {
    event.preventDefault();
    createRoom(event.currentTarget);
  }

  function handleJoinFormSubmit(event) {
    event.preventDefault();
    joinRoom(dom.joinRoomCode.value);
  }

  function handlePasswordFormSubmit(event) {
    event.preventDefault();
    joinRoom(state.pendingRoomCode, dom.passwordInput.value);
  }

  function handleQuickJoinSubmit(event) {
    event.preventDefault();
    const code = dom.quickRoomCode.value.trim().toUpperCase();
    openModal("join", code);
    dom.quickRoomCode.value = "";
  }

  function normalizeRoomCodeInput(event) {
    const input = event.currentTarget;
    input.value = input.value.toUpperCase().replace(/\s+/g, "").slice(0, ROOM_CODE_LENGTH);
  }

  function handleKeyboardInput(event) {
    if (event.key === "Escape") {
      closeModal();
    }
  }

  function attachInputHandlers() {
    document.addEventListener("click", handleDocumentClick);
    document.addEventListener("keydown", handleKeyboardInput);
    dom.createRoomForm.addEventListener("submit", handleCreateFormSubmit);
    dom.joinRoomForm.addEventListener("submit", handleJoinFormSubmit);
    dom.passwordForm.addEventListener("submit", handlePasswordFormSubmit);
    dom.quickJoinForm.addEventListener("submit", handleQuickJoinSubmit);
    dom.roomSearch.addEventListener("input", handleRoomSearchInput);
    dom.joinRoomCode.addEventListener("input", normalizeRoomCodeInput);
    dom.quickRoomCode.addEventListener("input", normalizeRoomCodeInput);
    window.addEventListener("pagehide", savePreferences);
  }

  // ================================
  // 啟動
  // ================================
  function initialize() {
    const savedPreferences = loadPreferences();
    const savedName = typeof savedPreferences.playerName === "string" ? savedPreferences.playerName : "";

    state.playerName = savedName.trim().slice(0, 16) || DEFAULT_PLAYER_NAME;
    state.sfxEnabled = savedPreferences.sfxEnabled !== false;
    state.rooms = DEFAULT_ROOMS.map(room => ({ ...room }));

    attachInputHandlers();
    renderRooms();
    syncAudioPreferences();
  }

  initialize();
})();
