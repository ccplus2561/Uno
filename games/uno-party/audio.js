(() => {
  "use strict";

  let audioContext = null;
  let enabled = true;

  function getAudioContext() {
    if (audioContext) {
      return audioContext;
    }

    const AudioContextConstructor = window.AudioContext || window.webkitAudioContext;

    if (!AudioContextConstructor) {
      return null;
    }

    try {
      audioContext = new AudioContextConstructor();
      return audioContext;
    } catch (error) {
      return null;
    }
  }

  function playTone(frequency, startOffset, duration, waveform, volume) {
    if (!enabled) {
      return;
    }

    const context = getAudioContext();

    if (!context) {
      return;
    }

    try {
      if (context.state === "suspended") {
        context.resume().catch(() => {});
      }

      const startTime = context.currentTime + startOffset;
      const oscillator = context.createOscillator();
      const gain = context.createGain();

      oscillator.type = waveform;
      oscillator.frequency.setValueAtTime(frequency, startTime);
      gain.gain.setValueAtTime(0.0001, startTime);
      gain.gain.exponentialRampToValueAtTime(volume, startTime + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start(startTime);
      oscillator.stop(startTime + duration + 0.02);
    } catch (error) {
      // Audio failures should never interrupt the lobby.
    }
  }

  function setEnabled(value) {
    enabled = Boolean(value);
  }

  function tap() {
    playTone(640, 0, 0.075, "sine", 0.035);
  }

  function success() {
    playTone(523.25, 0, 0.11, "triangle", 0.045);
    playTone(783.99, 0.09, 0.16, "triangle", 0.04);
  }

  function error() {
    playTone(220, 0, 0.13, "triangle", 0.035);
    playTone(185, 0.1, 0.16, "triangle", 0.03);
  }

  function open() {
    playTone(392, 0, 0.08, "sine", 0.025);
    playTone(587.33, 0.07, 0.1, "sine", 0.025);
  }

  function close() {
    playTone(587.33, 0, 0.07, "sine", 0.022);
    playTone(392, 0.06, 0.09, "sine", 0.02);
  }

  // ---------- 階段 5：遊戲事件音效掛點 ----------
  // 每個事件先用簡單合成音當占位；之後有音檔時，在 SOUND_FILES 填路徑即可，
  // 或在別的程式呼叫 GameAudio.register("play", "assets/sfx/play.mp3")。
  const SOUND_FILES = {
    deal: null,        // 發牌（每張）
    play: null,        // 出牌
    draw: null,        // 抽牌
    yourTurn: null,    // 輪到你
    otherTurn: null,   // 輪到別人
    skip: null,        // 出「跳過」
    reverse: null,     // 出「迴轉」
    plus2: null,       // 出「+2」
    wild: null,        // 出萬用牌
    wildDraw4: null,   // 出萬用 +4
    colorPick: null,   // 選好顏色
    uno: null,         // 喊 UNO
    timerWarn: null,   // 倒數快結束
    item: null,        // 使用道具
    emote: null,       // 表情／快速訊息
    playerJoin: null,  // 玩家加入
    playerLeave: null, // 玩家離開
    roundEnd: null,    // 回合結算
    win: null,         // 獲勝
    lose: null         // 落敗
  };

  const PLACEHOLDER_TONES = {
    deal: [[880, 0, 0.04, "triangle", 0.018]],
    play: [[420, 0, 0.06, "triangle", 0.035], [620, 0.04, 0.08, "triangle", 0.03]],
    draw: [[520, 0, 0.06, "sine", 0.03], [390, 0.05, 0.08, "sine", 0.025]],
    yourTurn: [[659.25, 0, 0.1, "triangle", 0.04], [987.77, 0.09, 0.16, "triangle", 0.035]],
    otherTurn: [[330, 0, 0.06, "sine", 0.015]],
    skip: [[300, 0, 0.08, "square", 0.018], [300, 0.1, 0.08, "square", 0.015]],
    reverse: [[700, 0, 0.07, "sine", 0.03], [500, 0.06, 0.09, "sine", 0.03]],
    plus2: [[440, 0, 0.07, "sawtooth", 0.018], [554.37, 0.07, 0.1, "sawtooth", 0.018]],
    wild: [[523.25, 0, 0.07, "triangle", 0.03], [659.25, 0.06, 0.07, "triangle", 0.03], [783.99, 0.12, 0.12, "triangle", 0.03]],
    wildDraw4: [[392, 0, 0.08, "sawtooth", 0.02], [311.13, 0.08, 0.08, "sawtooth", 0.02], [261.63, 0.16, 0.16, "sawtooth", 0.02]],
    colorPick: [[783.99, 0, 0.1, "sine", 0.03]],
    uno: [[880, 0, 0.09, "square", 0.02], [1174.66, 0.08, 0.16, "square", 0.02]],
    timerWarn: [[1046.5, 0, 0.05, "sine", 0.02]],
    item: [[600, 0, 0.06, "triangle", 0.03], [900, 0.05, 0.12, "triangle", 0.03]],
    emote: [[740, 0, 0.06, "sine", 0.025]],
    playerJoin: [[523.25, 0, 0.08, "sine", 0.03], [659.25, 0.07, 0.1, "sine", 0.03]],
    playerLeave: [[493.88, 0, 0.08, "sine", 0.025], [392, 0.07, 0.1, "sine", 0.02]],
    roundEnd: [[523.25, 0, 0.1, "triangle", 0.035], [659.25, 0.1, 0.1, "triangle", 0.035], [783.99, 0.2, 0.18, "triangle", 0.035]],
    win: [[523.25, 0, 0.1, "triangle", 0.04], [659.25, 0.1, 0.1, "triangle", 0.04], [783.99, 0.2, 0.1, "triangle", 0.04], [1046.5, 0.3, 0.25, "triangle", 0.04]],
    lose: [[392, 0, 0.14, "triangle", 0.03], [349.23, 0.14, 0.14, "triangle", 0.03], [293.66, 0.28, 0.24, "triangle", 0.03]]
  };

  const fileCache = {};

  function register(name, url) {
    if (!(name in SOUND_FILES)) return false;
    SOUND_FILES[name] = url || null;
    delete fileCache[name];
    return true;
  }

  function playFile(name) {
    const url = SOUND_FILES[name];
    if (!url || typeof Audio === "undefined") return false;
    try {
      if (!fileCache[name]) fileCache[name] = new Audio(url);
      const node = fileCache[name].cloneNode();
      node.volume = 0.6;
      const result = node.play();
      if (result && typeof result.catch === "function") result.catch(() => {});
      return true;
    } catch (error) {
      return false;
    }
  }

  function playEvent(name) {
    if (!enabled) return;
    if (playFile(name)) return;
    (PLACEHOLDER_TONES[name] || []).forEach(tone => playTone(...tone));
  }

  const events = {};
  Object.keys(SOUND_FILES).forEach(name => {
    events[name] = () => playEvent(name);
  });

  window.GameAudio = Object.freeze({
    setEnabled,
    tap,
    success,
    error,
    open,
    close,
    register,
    play: playEvent,
    eventNames: Object.freeze(Object.keys(SOUND_FILES)),
    ...events
  });
})();
