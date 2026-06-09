(function () {
  'use strict';

  // ============================================================
  // Configuration
  // ============================================================
  const CONFIG = {
    VIDEO_WIDTH: 640,
    VIDEO_HEIGHT: 480,
    COUNTDOWN_STEP_MS: 1000,
    STABILITY_MS: 500,
    RESULT_DISPLAY_MS: 3000,
    MIN_CONFIDENCE: 0.5,
  };

  const GESTURE_SYMBOLS = {
    Rock: '\u270A',
    Paper: '\u270B',
    Scissors: '\u270C\uFE0F',
  };

  const STATE = {
    IDLE: 'idle',
    COUNTDOWN: 'countdown',
    WAITING: 'waiting',
    CAPTURED: 'captured',
    ERROR: 'error',
  };

  // ============================================================
  // State
  // ============================================================
  let state = STATE.IDLE;
  let handsDetected = 0;
  let currentGestures = [null, null];
  let currentConfidence = [0, 0];
  let currentHandedness = [null, null];
  let currentLandmarks = [null, null];
  let capturedGestures = [null, null];
  let countdownTimer = null;
  let resultTimer = null;
  let waitingTimer = null;
  let roundActive = false;
  let waitingSnapshot = [null, null];
  let waitingStableSince = null;
  let playerFirstShow = [null, null];
  let playerReady = [false, false];

  // ============================================================
  // DOM References
  // ============================================================
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => document.querySelectorAll(sel);

  const video = $('#webcam');
  const canvas = $('#overlay');
  const ctx = canvas.getContext('2d');
  const countdownOverlay = $('#countdown-overlay');
  const countdownText = $('#countdown-text');
  const statusText = $('#status-text');
  const confidenceDisplay = $('#confidence-display');
  const p1Emoji = $('#p1-emoji');
  const p1Name = $('#p1-name');
  const p2Emoji = $('#p2-emoji');
  const p2Name = $('#p2-name');
  const player1Card = $('#player1-card');
  const player2Card = $('#player2-card');
  const resultArea = $('#result-area');
  const resultText = $('#result-text');
  const startBtn = $('#start-btn');
  const errorArea = $('#error-area');
  const errorText = $('#error-text');
  const historyBody = $('#history-body');
  const clearHistoryBtn = $('#clear-history');
  const p1Ready = $('#p1-ready');
  const p2Ready = $('#p2-ready');
  const readyArea = $('#ready-area');
  const readyStatus = $('#ready-status');

  // ============================================================
  // Webcam Setup
  // ============================================================
  async function setupWebcam() {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          width: CONFIG.VIDEO_WIDTH,
          height: CONFIG.VIDEO_HEIGHT,
          facingMode: 'user',
        },
      });
      video.srcObject = stream;
      return new Promise((resolve) => {
        video.onloadedmetadata = () => {
          video.play();
          canvas.width = video.videoWidth;
          canvas.height = video.videoHeight;
          setStatus('Ready', 'ready');
          updateStartButton();
          resolve();
        };
      });
    } catch (err) {
      setStatus('Camera access denied. Please allow camera.', 'error');
      startBtn.disabled = true;
      throw err;
    }
  }

  // ============================================================
  // MediaPipe Hands Setup
  // ============================================================
  let handsInstance = null;
  let cameraInstance = null;

  function setupMediaPipe() {
    handsInstance = new Hands({
      locateFile: (file) =>
        `https://cdn.jsdelivr.net/npm/@mediapipe/hands/${file}`,
    });

    handsInstance.setOptions({
      maxNumHands: 2,
      modelComplexity: 1,
      minDetectionConfidence: CONFIG.MIN_CONFIDENCE,
      minTrackingConfidence: CONFIG.MIN_CONFIDENCE,
    });

    handsInstance.onResults(onHandResults);

    cameraInstance = new Camera(video, {
      onFrame: async () => {
        try {
          await handsInstance.send({ image: video });
        } catch (e) {
        }
      },
      width: CONFIG.VIDEO_WIDTH,
      height: CONFIG.VIDEO_HEIGHT,
    });
  }

  // ============================================================
  // Gesture Recognition
  // ============================================================
  function isThumbExtended(lm) {
    const tip = lm[4];
    const ip = lm[3];
    const mcp = lm[2];
    const distTip = Math.hypot(tip.x - mcp.x, tip.y - mcp.y);
    const distIp = Math.hypot(ip.x - mcp.x, ip.y - mcp.y);
    return distTip > distIp * 1.1;
  }

  function isFingerExtended(lm, tipIdx, pipIdx) {
    return lm[tipIdx].y < lm[pipIdx].y;
  }

  function recognizeGesture(lm) {
    const thumb = isThumbExtended(lm);
    const index = isFingerExtended(lm, 8, 6);
    const middle = isFingerExtended(lm, 12, 10);
    const ring = isFingerExtended(lm, 16, 14);
    const pinky = isFingerExtended(lm, 20, 18);

    const ext = [thumb, index, middle, ring, pinky];
    const count = ext.filter(Boolean).length;

    if (count <= 1) {
      return { gesture: 'Rock', confidence: 0.8 + (1 - count / 5) * 0.2 };
    }
    if (index && middle && !ring && !pinky) {
      return { gesture: 'Scissors', confidence: 0.9 };
    }
    if (count >= 4) {
      return { gesture: 'Paper', confidence: 0.8 + (count / 5) * 0.2 };
    }
    if (index && middle && ring && !pinky) {
      return { gesture: 'Paper', confidence: 0.75 };
    }
    if (index && middle) {
      return { gesture: 'Scissors', confidence: 0.7 };
    }
    return { gesture: 'Rock', confidence: 0.6 };
  }

  // ============================================================
  // Drawing
  // ============================================================
  const HAND_CONNECTIONS = [
    [0, 1], [1, 2], [2, 3], [3, 4],
    [0, 5], [5, 6], [6, 7], [7, 8],
    [0, 9], [9, 10], [10, 11], [11, 12],
    [0, 13], [13, 14], [14, 15], [15, 16],
    [0, 17], [17, 18], [18, 19], [19, 20],
    [5, 9], [9, 13], [13, 17],
  ];

  function drawLandmarks(lm, handedness) {
    const w = canvas.width;
    const h = canvas.height;

    HAND_CONNECTIONS.forEach(([i, j]) => {
      ctx.beginPath();
      ctx.moveTo(lm[i].x * w, lm[i].y * h);
      ctx.lineTo(lm[j].x * w, lm[j].y * h);
      ctx.strokeStyle = 'rgba(167, 139, 250, 0.5)';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    });

    lm.forEach((pt, i) => {
      const x = pt.x * w;
      const y = pt.y * h;
      ctx.beginPath();
      ctx.arc(x, y, 3.5, 0, Math.PI * 2);
      if (i === 0) {
        ctx.fillStyle = '#f87171';
      } else if (i % 4 === 0) {
        ctx.fillStyle = '#a78bfa';
      } else {
        ctx.fillStyle = 'rgba(255, 255, 255, 0.6)';
      }
      ctx.fill();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.3)';
      ctx.lineWidth = 0.5;
      ctx.stroke();
    });
  }

  function drawBoundingBox(lm) {
    const w = canvas.width;
    const h = canvas.height;
    const xs = lm.map((p) => p.x * w);
    const ys = lm.map((p) => p.y * h);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    const pad = 12;

    ctx.strokeStyle = 'rgba(167, 139, 250, 0.3)';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([4, 4]);
    ctx.strokeRect(minX - pad, minY - pad, maxX - minX + pad * 2, maxY - minY + pad * 2);
    ctx.setLineDash([]);
  }

  function drawHandLabel(lm, label, idx) {
    const w = canvas.width;
    const h = canvas.height;
    const xs = lm.map((p) => p.x * w);
    const ys = lm.map((p) => p.y * h);
    const minY = Math.min(...ys);
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2;

    const color = idx === 0 ? '#8b5cf6' : '#3b82f6';
    ctx.font = 'bold 14px -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.shadowColor = 'rgba(0,0,0,0.7)';
    ctx.shadowBlur = 4;
    ctx.fillStyle = color;
    ctx.fillText(label, cx, minY - 16);
    ctx.shadowBlur = 0;
  }

  function clearCanvas() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  }

  // ============================================================
  // Player Assignment (by x-position)
  // ============================================================
  function assignPlayers(results) {
    const hands = results.multiHandLandmarks || [];
    const handedness = results.multiHandedness || [];
    if (hands.length === 0) return [];

    const indexed = hands.map((lm, i) => ({
      landmarks: lm,
      handedness: handedness[i]?.label || 'Unknown',
      avgX: lm.reduce((s, p) => s + p.x, 0) / lm.length,
    }));

    indexed.sort((a, b) => a.avgX - b.avgX);

    return indexed.map((h, i) => ({
      landmarks: h.landmarks,
      handedness: h.handedness,
      playerIdx: i,
    }));
  }

  // ============================================================
  // Hand Results Callback
  // ============================================================
  function onHandResults(results) {
    clearCanvas();

    const assigned = assignPlayers(results);
    handsDetected = assigned.length;

    for (let i = 0; i < 2; i++) {
      if (i < assigned.length) {
        const h = assigned[i];
        currentLandmarks[i] = h.landmarks;
        currentHandedness[i] = h.handedness;

        const rec = recognizeGesture(h.landmarks);
        currentGestures[i] = rec.gesture;
        currentConfidence[i] = rec.confidence;

        drawLandmarks(h.landmarks, h.handedness);
        drawBoundingBox(h.landmarks);
        drawHandLabel(
          h.landmarks,
          `P${i + 1} (${h.handedness})`,
          i
        );
      } else {
        currentLandmarks[i] = null;
        currentHandedness[i] = null;
        currentGestures[i] = null;
        currentConfidence[i] = 0;
      }
    }

    updateGestureDisplay();
    updateConfidenceDisplay();

    if (state === STATE.IDLE) {
      updateReadyDisplay();
      if (handsDetected >= 2) {
        setStatus('Press your key to ready up', 'ready');
      } else {
        setStatus('Show 2 hands to play', '');
      }
    }

    if (state === STATE.WAITING) {
      checkWaitingStability();
    }
  }

  // ============================================================
  // Game Logic
  // ============================================================
  function startRound() {
    if (state !== STATE.IDLE) return;
    if (!playerReady[0] || !playerReady[1]) {
      setStatus('Both players must ready up', 'error');
      return;
    }
    if (handsDetected < 2) {
      setStatus('Need 2 hands to start', 'error');
      return;
    }

    state = STATE.COUNTDOWN;
    roundActive = true;
    readyArea.style.display = 'none';
    startBtn.style.display = 'none';
    errorArea.style.display = 'none';
    resultArea.style.display = 'none';

    setStatus('Round starting...', 'countdown-active');
    startCountdownSequence();

    // Start gesture detection immediately (don't wait for countdown)
    waitingSnapshot = [null, null];
    waitingStableSince = null;
    playerFirstShow = [null, null];
    state = STATE.WAITING;
    setStatus('Show your gesture now!', 'ready');

    waitingTimer = setTimeout(() => {
      if (state === STATE.WAITING) {
        showError('Time out. Please try again.');
      }
    }, 15000);
  }

  function startCountdownSequence() {
    countdownOverlay.style.display = 'flex';
    let step = 0;
    const steps = ['3', '2', '1'];

    function showStep() {
      if (step < steps.length) {
        countdownText.textContent = steps[step];
        countdownText.className = '';
        countdownText.style.animation = 'none';
        void countdownText.offsetWidth;
        countdownText.style.animation = 'countdownPop 0.5s ease-out';
        step++;
        countdownTimer = setTimeout(showStep, CONFIG.COUNTDOWN_STEP_MS);
      } else {
        showGo();
      }
    }

    showStep();
  }

  function showGo() {
    countdownText.textContent = 'GO!';
    countdownText.className = 'go';
    countdownText.style.animation = 'none';
    void countdownText.offsetWidth;
    countdownText.style.animation = 'goFlash 0.4s ease-out';

    setTimeout(() => {
      countdownOverlay.style.display = 'none';
    }, 600);
  }

  function startWaiting() {
    state = STATE.WAITING;
    waitingSnapshot = [null, null];
    waitingStableSince = null;
    playerFirstShow = [null, null];
    setStatus('Show your gesture now!', 'ready');

    waitingTimer = setTimeout(() => {
      if (state === STATE.WAITING) {
        showError('Time out. Please try again.');
      }
    }, 15000);
  }

  function checkWaitingStability() {
    if (handsDetected < 2) {
      waitingSnapshot = [null, null];
      waitingStableSince = null;
      return;
    }

    for (let i = 0; i < 2; i++) {
      if (currentGestures[i] && playerFirstShow[i] === null) {
        playerFirstShow[i] = performance.now();
      }
    }

    for (let i = 0; i < 2; i++) {
      if (!currentGestures[i]) {
        waitingSnapshot = [null, null];
        waitingStableSince = null;
        return;
      }
    }

    if (playerFirstShow[0] !== null && playerFirstShow[1] !== null) {
      const diff = Math.abs(playerFirstShow[0] - playerFirstShow[1]);
      if (diff > 200) {
        const lateIdx = playerFirstShow[0] > playerFirstShow[1] ? 0 : 1;
        clearTimers();
        capturedGestures = [currentGestures[0], currentGestures[1]];
        state = STATE.CAPTURED;
        const winner = lateIdx === 0 ? 'Player 2' : 'Player 1';
        showLatePenalty(capturedGestures[0], capturedGestures[1], winner, lateIdx);
        saveToHistory(capturedGestures[0], capturedGestures[1], winner);
        setStatus('Round complete!', 'result-ready');
        resultTimer = setTimeout(resetToIdle, CONFIG.RESULT_DISPLAY_MS);
        return;
      }
    }

    if (!waitingSnapshot[0] && !waitingSnapshot[1]) {
      waitingSnapshot = [currentGestures[0], currentGestures[1]];
      waitingStableSince = Date.now();
      return;
    }

    const stable = currentGestures[0] === waitingSnapshot[0] && currentGestures[1] === waitingSnapshot[1];

    if (!stable) {
      waitingSnapshot = [currentGestures[0], currentGestures[1]];
      waitingStableSince = Date.now();
      return;
    }

    if (waitingStableSince && (Date.now() - waitingStableSince >= CONFIG.STABILITY_MS)) {
      captureResult();
    }
  }

  function captureResult() {
    clearTimers();

    capturedGestures = [currentGestures[0], currentGestures[1]];
    state = STATE.CAPTURED;

    if (!capturedGestures[0] || !capturedGestures[1]) {
      showError('Lost hand tracking. Please try again.');
      return;
    }

    const winner = determineWinner(capturedGestures[0], capturedGestures[1]);
    showResult(capturedGestures[0], capturedGestures[1], winner);
    saveToHistory(capturedGestures[0], capturedGestures[1], winner);

    setStatus('Round complete!', 'result-ready');
    resultTimer = setTimeout(resetToIdle, CONFIG.RESULT_DISPLAY_MS);
  }

  function resetToIdle() {
    clearAllTimers();
    state = STATE.IDLE;
    roundActive = false;
    capturedGestures = [null, null];
    waitingSnapshot = [null, null];
    waitingStableSince = null;
    playerFirstShow = [null, null];
    playerReady = [false, false];
    readyArea.style.display = 'block';
    startBtn.style.display = 'none';
    resultArea.style.display = 'none';
    errorArea.style.display = 'none';
    countdownOverlay.style.display = 'none';

    player1Card.className = 'player-card';
    player2Card.className = 'player-card';

    if (handsDetected >= 2) {
      setStatus('Press your key to ready up', 'ready');
    } else {
      setStatus('Show 2 hands to play', '');
    }

    updateReadyDisplay();
    updateGestureDisplay();
  }

  // ============================================================
  // Winner Logic
  // ============================================================
  function determineWinner(g1, g2) {
    if (g1 === g2) return 'Draw';
    if (
      (g1 === 'Rock' && g2 === 'Scissors') ||
      (g1 === 'Scissors' && g2 === 'Paper') ||
      (g1 === 'Paper' && g2 === 'Rock')
    ) {
      return 'Player 1';
    }
    return 'Player 2';
  }

  // ============================================================
  // UI Updates
  // ============================================================
  function setStatus(msg, className) {
    statusText.textContent = msg;
    statusText.className = 'status-text' + (className ? ' ' + className : '');
  }

  function updateGestureDisplay() {
    if (state === STATE.WAITING) {
      if (currentGestures[0]) {
        p1Emoji.textContent = GESTURE_SYMBOLS[currentGestures[0]] || '?';
        p1Name.textContent = currentGestures[0];
        p1Name.style.color = '';
        player1Card.className = 'player-card active';
      } else {
        p1Emoji.textContent = '...';
        p1Name.textContent = 'Waiting...';
        p1Name.style.color = 'var(--text-muted)';
        player1Card.className = 'player-card';
      }
      if (currentGestures[1]) {
        p2Emoji.textContent = GESTURE_SYMBOLS[currentGestures[1]] || '?';
        p2Name.textContent = currentGestures[1];
        p2Name.style.color = '';
        player2Card.className = 'player-card active';
      } else {
        p2Emoji.textContent = '...';
        p2Name.textContent = 'Waiting...';
        p2Name.style.color = 'var(--text-muted)';
        player2Card.className = 'player-card';
      }
      return;
    }

    if (state === STATE.CAPTURED) {
      if (capturedGestures[0]) {
        p1Emoji.textContent = GESTURE_SYMBOLS[capturedGestures[0]] || '?';
        p1Name.textContent = capturedGestures[0];
        p1Name.style.color = '';
      }
      if (capturedGestures[1]) {
        p2Emoji.textContent = GESTURE_SYMBOLS[capturedGestures[1]] || '?';
        p2Name.textContent = capturedGestures[1];
        p2Name.style.color = '';
      }
      return;
    }

    if (currentGestures[0]) {
      p1Emoji.textContent = GESTURE_SYMBOLS[currentGestures[0]] || '?';
      p1Name.textContent = currentGestures[0];
      p1Name.style.color = '';
    } else {
      p1Emoji.textContent = '-';
      p1Name.textContent = 'Waiting...';
      p1Name.style.color = '';
      player1Card.className = 'player-card';
    }

    if (currentGestures[1]) {
      p2Emoji.textContent = GESTURE_SYMBOLS[currentGestures[1]] || '?';
      p2Name.textContent = currentGestures[1];
      p2Name.style.color = '';
    } else {
      p2Emoji.textContent = '-';
      p2Name.textContent = 'Waiting...';
      p2Name.style.color = '';
    }
  }

  function updateConfidenceDisplay() {
    const confs = currentConfidence.filter((c) => c > 0);
    if (confs.length > 0) {
      const avg = (confs.reduce((a, b) => a + b, 0) / confs.length * 100).toFixed(0);
      confidenceDisplay.textContent = `Conf: ${avg}%`;
    } else {
      confidenceDisplay.textContent = 'Conf: --%';
    }
  }

  function updateStartButton() {
    if (state === STATE.IDLE) {
      startBtn.disabled = handsDetected < 2;
      startBtn.innerHTML = '<span class="btn-icon">▶</span> Start Round';
    }
  }

  function toggleReady(playerIdx) {
    if (state !== STATE.IDLE) return;
    if (handsDetected < 2) {
      setStatus('Need 2 hands to ready up', 'error');
      return;
    }
    playerReady[playerIdx] = !playerReady[playerIdx];
    updateReadyDisplay();

    if (playerReady[0] && playerReady[1]) {
      readyStatus.textContent = 'Both ready! Starting...';
      readyStatus.className = 'ready-status both-ready';
      setTimeout(startRound, 400);
    }
  }

  function updateReadyDisplay() {
    const p1 = playerReady[0];
    const p2 = playerReady[1];

    if (p1) {
      p1Ready.textContent = '\u2705 Ready!';
      p1Ready.className = 'player-ready ready';
      player1Card.className = 'player-card ready-p1';
    } else {
      p1Ready.innerHTML = 'Press <kbd>A</kbd> to ready';
      p1Ready.className = 'player-ready';
      if (state === STATE.IDLE) player1Card.className = 'player-card';
    }

    if (p2) {
      p2Ready.textContent = '\u2705 Ready!';
      p2Ready.className = 'player-ready ready';
      player2Card.className = 'player-card ready-p2';
    } else {
      p2Ready.innerHTML = 'Press <kbd>L</kbd> to ready';
      p2Ready.className = 'player-ready';
      if (state === STATE.IDLE) player2Card.className = 'player-card';
    }

    if (p1 && p2) {
      readyStatus.textContent = 'Both ready!';
      readyStatus.className = 'ready-status both-ready';
    } else {
      readyStatus.innerHTML = 'Press <kbd>A</kbd> (P1) + <kbd>L</kbd> (P2) to ready up';
      readyStatus.className = 'ready-status';
    }
  }

  function showResult(g1, g2, winner) {
    resultArea.style.display = 'block';

    const g1Sym = GESTURE_SYMBOLS[g1] || g1;
    const g2Sym = GESTURE_SYMBOLS[g2] || g2;

    let cls;
    if (winner === 'Draw') {
      cls = 'draw';
      resultText.textContent = `\uD83E\uDD1D Draw! Both chose ${g1}`;
    } else if (winner === 'Player 1') {
      cls = 'win-p1';
      resultText.textContent = `\uD83C\uDFC6 Player 1 wins! ${g1} beats ${g2}`;
    } else {
      cls = 'win-p2';
      resultText.textContent = `\uD83C\uDFC6 Player 2 wins! ${g2} beats ${g1}`;
    }

    resultText.className = 'result-text ' + cls;

    player1Card.className = 'player-card' + (winner === 'Player 1' ? ' winner' : winner === 'Player 2' ? ' loser' : '');
    player2Card.className = 'player-card' + (winner === 'Player 2' ? ' winner' : winner === 'Player 1' ? ' loser' : '');
  }

  function showLatePenalty(g1, g2, winner, lateIdx) {
    resultArea.style.display = 'block';
    const latePlayer = lateIdx + 1;
    const g1Sym = GESTURE_SYMBOLS[g1] || g1;
    const g2Sym = GESTURE_SYMBOLS[g2] || g2;
    const cls = winner === 'Player 1' ? 'win-p1' : 'win-p2';
    resultText.textContent = `\u26A0\uFE0F Player ${latePlayer} showed too late! ${winner} wins!`;
    resultText.className = 'result-text ' + cls;

    player1Card.className = 'player-card' + (winner === 'Player 1' ? ' winner' : ' loser');
    player2Card.className = 'player-card' + (winner === 'Player 2' ? ' winner' : ' loser');

    updateGestureDisplay();
  }

  function showError(msg) {
    clearTimers();
    state = STATE.ERROR;
    countdownOverlay.style.display = 'none';
    errorArea.style.display = 'flex';
    errorText.textContent = msg;
    setStatus('Gesture error', 'error');

    setTimeout(resetToIdle, 2000);
  }

  // ============================================================
  // Match History
  // ============================================================
  const HISTORY_KEY = 'oan-tu-ti-history';

  function getHistory() {
    try {
      return JSON.parse(localStorage.getItem(HISTORY_KEY)) || [];
    } catch {
      return [];
    }
  }

  function saveToHistory(g1, g2, result) {
    const history = getHistory();
    history.unshift({
      timestamp: Date.now(),
      player1: g1,
      player2: g2,
      result: result,
    });
    if (history.length > 50) history.length = 50;
    localStorage.setItem(HISTORY_KEY, JSON.stringify(history));
    renderHistory();
  }

  function clearHistory() {
    localStorage.removeItem(HISTORY_KEY);
    renderHistory();
  }

  function renderHistory() {
    const history = getHistory();
    if (history.length === 0) {
      historyBody.innerHTML =
        '<tr><td colspan="4" class="empty-history">No matches yet. Play a round!</td></tr>';
      return;
    }

    historyBody.innerHTML = history
      .map((entry) => {
        const ts = new Date(entry.timestamp).toLocaleString();
        const sym1 = GESTURE_SYMBOLS[entry.player1] || entry.player1;
        const sym2 = GESTURE_SYMBOLS[entry.player2] || entry.player2;
        let cls = '';
        if (entry.result === 'Player 1') cls = 'win';
        else if (entry.result === 'Player 2') cls = 'lose';
        else cls = 'draw';
        return `<tr>
          <td>${ts}</td>
          <td>${sym1} ${entry.player1}</td>
          <td>${sym2} ${entry.player2}</td>
          <td class="${cls}">${entry.result}</td>
        </tr>`;
      })
      .join('');
  }

  // ============================================================
  // Timer Helpers
  // ============================================================
  function clearTimers() {
    if (countdownTimer) {
      clearTimeout(countdownTimer);
      countdownTimer = null;
    }
    if (waitingTimer) {
      clearTimeout(waitingTimer);
      waitingTimer = null;
    }
  }

  function clearAllTimers() {
    clearTimers();
    if (resultTimer) {
      clearTimeout(resultTimer);
      resultTimer = null;
    }
  }

  function cancelRound() {
    clearAllTimers();
    if (state === STATE.COUNTDOWN) {
      state = STATE.IDLE;
      countdownOverlay.style.display = 'none';
      setStatus('Round cancelled', '');
      playerReady = [false, false];
      updateReadyDisplay();
      setTimeout(resetToIdle, 500);
    }
  }

  // ============================================================
  // Event Handlers
  // ============================================================
  startBtn.addEventListener('click', startRound);

  clearHistoryBtn.addEventListener('click', clearHistory);

  document.addEventListener('keydown', (e) => {
    const key = e.key.toLowerCase();
    if (key === 'a') {
      toggleReady(0);
    } else if (key === 'l') {
      toggleReady(1);
    }
  });

  // ============================================================
  // Init
  // ============================================================
  async function init() {
    try {
      await setupWebcam();
      setupMediaPipe();
      renderHistory();
      readyArea.style.display = 'block';
      startBtn.style.display = 'none';
      setStatus('Show 2 hands to play', '');

      video.addEventListener('play', () => {
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
      });

      cameraInstance.start();

      window.addEventListener('beforeunload', () => {
        clearAllTimers();
        if (cameraInstance) cameraInstance.stop();
      });
    } catch (err) {
      console.error('Init error:', err);
      setStatus('Failed to initialize. ' + err.message, 'error');
      startBtn.disabled = true;
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
