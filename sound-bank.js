(() => {
  const $ = id => document.getElementById(id);
  const AUDIO_EXTENSIONS = /\.(?:m4a|wav|aac|mp3)$/iu;
  const state = {
    items: [],
    index: 0,
    mode: 'record',
    durationMode: 'manual',
    sourceBlob: null,
    sourceUrl: null,
    sourceDurationMs: 0,
    sourceBuffer: null,
    sourcePeaks: null,
    displayedPeaks: null,
    displayedDurationMs: 0,
    selectionStartMs: 0,
    selectionEndMs: 0,
    pointerStart: null,
    mediaStream: null,
    captureContext: null,
    captureProcessor: null,
    captureSource: null,
    captureGain: null,
    captureChunks: [],
    capturing: false,
    paused: false,
    sessionActive: false,
    elapsedMs: 0,
    captureStartedAt: 0,
    countdownTimer: 0,
    countdownResolve: null,
    nextTimer: 0,
    audioUrl: null,
    currentDisplayBlob: null,
    recordingTimer: 0,
    recordingPaused: false,
    sourceContext: null,
    database: null,
    saveTimer: 0,
  };

  function setStatus(message, isError = false) {
    const status = $('soundBankStatus');
    status.textContent = message;
    status.dataset.error = String(isError);
  }

  function formatTime(milliseconds) {
    const value = Math.max(0, Number(milliseconds) || 0) / 1000;
    const minutes = Math.floor(value / 60);
    const seconds = value % 60;
    return `${minutes}:${seconds.toFixed(1).padStart(4, '0')}`;
  }

  function safeFileBase(value) {
    const basename = String(value || '')
      .split(/[\\/]/u)
      .pop()
      .replace(AUDIO_EXTENSIONS, '')
      .normalize('NFC')
      .replace(/[<>:"|?*\u0000-\u001f]/gu, '')
      .replace(/\s+/gu, '_')
      .replace(/_+/gu, '_')
      .replace(/^\.+|\.+$/gu, '')
      .slice(0, 100);
    return basename || 'son';
  }

  function uniqueFileBase(value, excludedItem) {
    const base = safeFileBase(value);
    const used = new Set(
      state.items
        .filter(item => item !== excludedItem)
        .map(item => item.fileName.toLocaleLowerCase('fr-FR')),
    );
    let candidate = base;
    let suffix = 2;
    while (used.has(candidate.toLocaleLowerCase('fr-FR'))) {
      candidate = `${base}_${suffix++}`;
    }
    return candidate;
  }

  function decodeNameList(value) {
    const parsed = JSON.parse(value);
    let entries;
    if (Array.isArray(parsed)) {
      entries = parsed;
    } else if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      entries = parsed.names || parsed.items || parsed.words;
    }
    if (!Array.isArray(entries) || entries.length === 0) {
      throw Error('Le JSON doit contenir une liste non vide, ou une propriété « names », « items » ou « words ».');
    }
    if (entries.length > 1000) throw Error('La liste est limitée à 1 000 sons.');
    const names = entries.map((entry, index) => {
      const name = typeof entry === 'string'
        ? entry.trim()
        : String(entry?.name ?? entry?.text ?? entry?.word ?? '').trim();
      if (!name) throw Error(`Le nom du son ${index + 1} est vide ou invalide.`);
      const fileName = safeFileBase(
        typeof entry === 'object' && entry !== null
          ? entry.fileName || entry.filename || entry.name || name
          : name,
      );
      const duration = Number(
        typeof entry === 'object' && entry !== null
          ? entry.durationSeconds ?? entry.duration ?? 0
          : 0,
      );
      return {
        id: `${Date.now()}-${index}-${Math.random().toString(36).slice(2, 8)}`,
        name,
        fileName,
        durationSeconds: Number.isFinite(duration) && duration > 0
          ? Math.min(60, duration)
          : 0,
        clipBlob: null,
        durationMs: 0,
        startMs: 0,
        endMs: 0,
        done: false,
      };
    });
    const used = new Set();
    for (const item of names) {
      const base = item.fileName.toLocaleLowerCase('fr-FR');
      let candidate = base;
      let suffix = 2;
      while (used.has(candidate)) candidate = `${base}_${suffix++}`;
      used.add(candidate);
      item.fileName = candidate;
    }
    return names;
  }

  function openSoundBankDatabase() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open('studio-whatsapp-creations', 4);
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains('projects')) {
          database.createObjectStore('projects', { keyPath: 'id' });
        }
        if (!database.objectStoreNames.contains('musicAssets')) {
          database.createObjectStore('musicAssets', { keyPath: 'id' });
        }
        if (!database.objectStoreNames.contains('sermons')) {
          database.createObjectStore('sermons', { keyPath: 'id' });
        }
        if (!database.objectStoreNames.contains('soundSessions')) {
          database.createObjectStore('soundSessions', { keyPath: 'id' });
        }
      };
      request.onsuccess = () => {
        state.database = request.result;
        state.database.onversionchange = () => state.database.close();
        resolve(state.database);
      };
      request.onerror = () => reject(request.error || Error('Ouverture du stockage local impossible.'));
      request.onblocked = () => reject(Error('Ferme les autres onglets Studio WA puis réessaie.'));
    });
  }

  function readSession() {
    return new Promise((resolve, reject) => {
      const transaction = state.database.transaction('soundSessions', 'readonly');
      const request = transaction.objectStore('soundSessions').get('active');
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error || Error('Lecture de la session de sons impossible.'));
      transaction.onabort = () => reject(transaction.error || Error('Lecture de la session annulée.'));
    });
  }

  function saveSession() {
    if (!state.database) return Promise.reject(Error('Le stockage local n’est pas prêt.'));
    const record = {
      id: 'active',
      updatedAt: Date.now(),
      items: state.items,
      index: state.index,
    };
    return new Promise((resolve, reject) => {
      const transaction = state.database.transaction('soundSessions', 'readwrite');
      const request = transaction.objectStore('soundSessions').put(record);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error || request.error || Error('Sauvegarde locale impossible.'));
      transaction.onabort = () => reject(transaction.error || Error('Sauvegarde locale annulée.'));
    });
  }

  function queueSave() {
    clearTimeout(state.saveTimer);
    state.saveTimer = setTimeout(() => {
      saveSession().catch(error => setStatus(`Sauvegarde locale impossible : ${error.message}`, true));
    }, 250);
  }

  function currentItem() {
    return state.items[state.index] || null;
  }

  function setMode(mode) {
    if (state.capturing || state.countdownTimer) {
      setStatus('Termine ou annule le compte à rebours avant de changer de mode.', true);
      return;
    }
    state.mode = mode;
    $('soundBank').dataset.mode = mode;
    $('soundBankRecordMode').classList.toggle('active', mode === 'record');
    $('soundBankCutMode').classList.toggle('active', mode === 'cut');
    $('soundBankRecordMode').setAttribute('aria-pressed', String(mode === 'record'));
    $('soundBankCutMode').setAttribute('aria-pressed', String(mode === 'cut'));
    $('soundBankRecordSettings').hidden = mode !== 'record';
    $('soundBankCutSettings').hidden = mode !== 'cut';
    if (mode === 'cut' && !state.sourceBlob) $('soundBankPreparation').open = true;
    updateCurrentCard();
  }

  function renderItems() {
    const list = $('soundBankItems');
    list.replaceChildren();
    if (!state.items.length) {
      const empty = document.createElement('p');
      empty.className = 'empty-history';
      empty.textContent = 'Importe une liste JSON pour commencer.';
      list.append(empty);
      $('soundBankProgress').textContent = 'Aucune liste chargée';
      $('soundBankListSummary').textContent = 'Liste complète';
      $('soundBankStart').disabled = true;
      $('soundBankExport').disabled = true;
      updateCurrentCard();
      return;
    }
    const doneCount = state.items.filter(item => item.done && item.clipBlob instanceof Blob).length;
    $('soundBankProgress').textContent = `${doneCount} / ${state.items.length} sons prêts`;
    $('soundBankListSummary').textContent = `Liste complète · ${state.items.length} sons`;
    $('soundBankStart').disabled = state.sessionActive || state.paused || !state.database;
    $('soundBankExport').disabled = doneCount === 0;
    for (const [index, item] of state.items.entries()) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'sound-bank-item';
      button.dataset.soundBankIndex = String(index);
      button.setAttribute('aria-current', String(index === state.index));
      button.disabled = state.capturing || Boolean(state.countdownTimer);
      const status = document.createElement('span');
      status.className = 'sound-bank-item-status';
      status.textContent = item.done && item.clipBlob instanceof Blob ? '✓' : '○';
      const name = document.createElement('span');
      name.className = 'sound-bank-item-name';
      name.textContent = item.name;
      const file = document.createElement('span');
      file.className = 'sound-bank-item-file';
      file.textContent = `${item.fileName}.wav`;
      button.append(status, name, file);
      button.addEventListener('click', () => selectItem(index));
      list.append(button);
    }
    updateCurrentCard();
  }

  function updateCurrentCard() {
    const item = currentItem();
    $('soundBankCurrentCard').hidden = !item;
    if (!item) return;
    $('soundBank').dataset.mode = state.mode;
    $('soundBankCurrentName').textContent = item.name;
    $('soundBankCurrentCount').textContent = `SON ${state.index + 1} / ${state.items.length}`;
    const nextItem = state.items[state.index + 1];
    $('soundBankNextName').textContent = nextItem?.name || 'Fin de la liste';
    $('soundBankNextCount').textContent = nextItem
      ? `À SUIVRE · SON ${state.index + 2} / ${state.items.length}`
      : 'FIN DE LA LISTE';
    $('soundBankNextName').parentElement.classList.toggle('is-empty', !nextItem);
    $('soundBankFileName').value = item.fileName;
    $('soundBankFileNamePreview').textContent = `${item.fileName}.wav`;
    $('soundBankRedo').disabled = state.capturing || Boolean(state.countdownTimer) || !item.done;
    $('soundBankRedo').hidden = !item.done;
    $('soundBankStart').hidden = state.sessionActive || state.paused || state.capturing || Boolean(state.countdownTimer);
    $('soundBankFinish').disabled = (!state.capturing && !state.recordingPaused) || state.durationMode === 'fixed';
    $('soundBankFinish').hidden = !state.capturing && !state.recordingPaused;
    const canResume = state.paused && !state.awaitingReview && !item.done;
    $('soundBankPause').disabled = !state.sessionActive && !state.capturing && !state.recordingPaused && !canResume;
    $('soundBankPause').hidden = !state.sessionActive && !state.capturing && !state.recordingPaused && !canResume;
    $('soundBankPause').textContent = state.paused ? '▶ Reprendre' : state.capturing ? 'Ⅱ Pause micro' : 'Ⅱ Pause session';
    $('soundBankContinue').hidden = !state.awaitingReview;
    $('soundBankRecordSettings').querySelectorAll('input,select,button').forEach(element => {
      if (element.id !== 'soundBankPause' && element.id !== 'soundBankFinish' && element.id !== 'soundBankRedo') {
        element.disabled = state.capturing || Boolean(state.countdownTimer);
      }
    });
    $('soundBankCutSettings').hidden = state.mode !== 'cut';
    $('soundBankRecordSettings').hidden = state.mode !== 'record';
    $('soundBankRecordActions').hidden = state.mode !== 'record';
    $('soundBankCutActions').hidden = state.mode !== 'cut';
    $('soundBankWaveEditor').hidden = state.mode !== 'cut' || !state.sourceBlob;
    $('soundBankRecordSettings').classList.toggle(
      'sound-bank-record-settings-fixed',
      $('soundBankDurationMode').value === 'fixed',
    );
    if (state.mode === 'cut') {
      const duration = state.sourceDurationMs;
      const start = item.startMs;
      const end = item.endMs;
      $('soundBankClipAudio').hidden = true;
      $('soundBankTrimStart').max = String(duration);
      $('soundBankTrimEnd').max = String(duration);
      $('soundBankTrimStart').value = String(start);
      $('soundBankTrimEnd').value = String(end);
      $('soundBankTrimStart').disabled = !state.sourceBlob || state.sessionActive;
      $('soundBankTrimEnd').disabled = !state.sourceBlob || state.sessionActive;
      $('soundBankPlaySelection').disabled = !state.sourceBlob || end - start < 100;
      $('soundBankSaveSegment').disabled = !state.sourceBlob || end - start < 100;
      $('soundBankSkipSegment').disabled = !state.sourceBlob;
      $('soundBankAudioDuration').textContent = formatTime(duration);
      $('soundBankSelectionStart').textContent = formatTime(start);
      $('soundBankSelectionEnd').textContent = formatTime(end);
      state.displayedPeaks = state.sourcePeaks;
      state.displayedDurationMs = duration;
      state.selectionStartMs = start;
      state.selectionEndMs = end;
      drawWaveform();
    } else if (item.clipBlob instanceof Blob) {
      $('soundBankAudioDuration').textContent = formatTime(item.durationMs);
      $('soundBankSelectionStart').textContent = '0:00.0';
      $('soundBankSelectionEnd').textContent = formatTime(item.durationMs);
      $('soundBankPlaySelection').disabled = true;
      $('soundBankSaveSegment').disabled = true;
      $('soundBankSkipSegment').disabled = true;
      $('soundBankTrimStart').disabled = true;
      $('soundBankTrimEnd').disabled = true;
      if (state.mode !== 'record') $('soundBankClipAudio').hidden = true;
      state.selectionStartMs = 0;
      state.selectionEndMs = item.durationMs;
      void showRecordedClip(item);
    } else {
      state.displayedPeaks = null;
      state.displayedDurationMs = 0;
      $('soundBankAudioDuration').textContent = '0:00.0';
      $('soundBankSelectionStart').textContent = '0:00.0';
      $('soundBankSelectionEnd').textContent = '0:00.0';
      $('soundBankTrimStart').disabled = true;
      $('soundBankTrimEnd').disabled = true;
      $('soundBankPlaySelection').disabled = true;
      $('soundBankSaveSegment').disabled = true;
      $('soundBankSkipSegment').disabled = true;
      $('soundBankClipAudio').hidden = true;
      drawWaveform();
    }
    $('soundBankExport').disabled = !state.items.some(entry => entry.done && entry.clipBlob instanceof Blob);
    $('soundBankStart').disabled = !state.items.length || state.sessionActive || state.paused || !state.database;
    $('soundBankStatus').textContent = item.done
      ? `Fichier prêt : ${item.fileName}.wav${state.mode === 'record' ? ' — écoute ci-dessous ou refais cette prise.' : ''}`
      : state.mode === 'cut'
        ? 'Glisse sur l’onde pour choisir le passage à exporter.'
        : 'Prêt. Démarre la session pour lancer le compte à rebours.';
  }

  function selectItem(index) {
    if (!Number.isInteger(index) || index < 0 || index >= state.items.length) return;
    if (state.capturing || state.countdownTimer) {
      setStatus('Termine le son en cours avant de changer de nom.', true);
      return;
    }
    state.index = index;
    queueSave();
    renderItems();
  }

  function updateWaveSelection(startMs, endMs) {
    const duration = state.displayedDurationMs;
    state.selectionStartMs = Math.max(0, Math.min(duration, Math.round(startMs)));
    state.selectionEndMs = Math.max(0, Math.min(duration, Math.round(endMs)));
    if (state.selectionStartMs > state.selectionEndMs) {
      [state.selectionStartMs, state.selectionEndMs] = [state.selectionEndMs, state.selectionStartMs];
    }
    if (state.mode === 'cut') {
      const item = currentItem();
      item.startMs = state.selectionStartMs;
      item.endMs = state.selectionEndMs;
      item.done = item.clipBlob instanceof Blob;
      $('soundBankTrimStart').value = String(item.startMs);
      $('soundBankTrimEnd').value = String(item.endMs);
      $('soundBankSelectionStart').textContent = formatTime(item.startMs);
      $('soundBankSelectionEnd').textContent = formatTime(item.endMs);
      $('soundBankPlaySelection').disabled = item.endMs - item.startMs < 100;
      $('soundBankSaveSegment').disabled = item.endMs - item.startMs < 100;
      $('soundBankStatus').textContent = `Sélection : ${formatTime(item.startMs)} – ${formatTime(item.endMs)}`;
      queueSave();
    }
    drawWaveform();
  }

  function drawWaveform() {
    const canvas = $('soundBankWaveform');
    if (!canvas) return;
    const context = canvas.getContext('2d');
    const { width, height } = canvas;
    const center = height / 2;
    context.clearRect(0, 0, width, height);
    context.fillStyle = '#0c121c';
    context.fillRect(0, 0, width, height);
    context.strokeStyle = '#465164';
    context.lineWidth = 1;
    context.beginPath();
    context.moveTo(0, center);
    context.lineTo(width, center);
    context.stroke();
    if (state.displayedPeaks?.length) {
      const peakCount = state.displayedPeaks.length / 2;
      const startX = state.displayedDurationMs
        ? state.selectionStartMs / state.displayedDurationMs * width
        : 0;
      const endX = state.displayedDurationMs
        ? state.selectionEndMs / state.displayedDurationMs * width
        : 0;
      if (endX > startX) {
        context.fillStyle = '#e6c38232';
        context.fillRect(startX, 0, endX - startX, height);
      }
      context.strokeStyle = '#69c7d2';
      for (let index = 0; index < peakCount; index++) {
        const minimum = state.displayedPeaks[index * 2];
        const maximum = state.displayedPeaks[index * 2 + 1];
        const x = Math.floor(index / peakCount * width);
        context.beginPath();
        context.moveTo(x, center - maximum * height * 0.4);
        context.lineTo(x, center - minimum * height * 0.4);
        context.stroke();
      }
      if (endX > startX) {
        context.strokeStyle = '#f2d18f';
        context.lineWidth = 2;
        context.beginPath();
        context.moveTo(startX, 0);
        context.lineTo(startX, height);
        context.moveTo(endX, 0);
        context.lineTo(endX, height);
        context.stroke();
      }
    }
    const max = state.displayedDurationMs || 1;
    canvas.setAttribute('aria-valuenow', String(Math.round(state.selectionEndMs / max * 100)));
  }

  async function decodeAudioBlob(blob) {
    const AudioContextConstructor = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextConstructor) throw Error('Le décodage audio n’est pas pris en charge dans ce navigateur.');
    const context = new AudioContextConstructor();
    try {
      const buffer = await context.decodeAudioData(await blob.arrayBuffer());
      const peakCount = 1200;
      const peaks = new Float32Array(peakCount * 2);
      const channels = Array.from({ length: buffer.numberOfChannels }, (_, index) => buffer.getChannelData(index));
      const samplesPerPeak = Math.max(1, Math.ceil(buffer.length / peakCount));
      for (let peak = 0; peak < peakCount; peak++) {
        const from = peak * samplesPerPeak;
        const to = Math.min(buffer.length, from + samplesPerPeak);
        let minimum = 0;
        let maximum = 0;
        for (let frame = from; frame < to; frame++) {
          for (const channel of channels) {
            minimum = Math.min(minimum, channel[frame]);
            maximum = Math.max(maximum, channel[frame]);
          }
        }
        peaks[peak * 2] = minimum;
        peaks[peak * 2 + 1] = maximum;
      }
      let level = 0;
      for (const peak of peaks) level = Math.max(level, Math.abs(peak));
      if (level > 0) {
        for (let index = 0; index < peaks.length; index++) peaks[index] /= level;
      }
      return { buffer, peaks };
    } finally {
      if (context.state !== 'closed') await context.close();
    }
  }

  function addCaptureSamples(event) {
    if (!state.capturing) return;
    state.captureChunks.push(new Float32Array(event.inputBuffer.getChannelData(0)));
  }

  async function prepareMicrophone() {
    if (state.mediaStream && state.captureContext?.state !== 'closed') return;
    if (!navigator.mediaDevices?.getUserMedia) {
      throw Error('Le micro nécessite Chrome/Edge à jour et une page servie en HTTPS (ou sur localhost).');
    }
    state.mediaStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    const AudioContextConstructor = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextConstructor) throw Error('L’enregistrement audio n’est pas pris en charge.');
    state.captureContext = new AudioContextConstructor({ sampleRate: 16000 });
    await state.captureContext.resume();
    if (state.captureContext.state !== 'running') throw Error('Le moteur audio du navigateur n’a pas démarré.');
    state.captureSource = state.captureContext.createMediaStreamSource(state.mediaStream);
    state.captureProcessor = state.captureContext.createScriptProcessor(4096, 1, 1);
    state.captureGain = state.captureContext.createGain();
    state.captureGain.gain.value = 0;
    state.captureProcessor.onaudioprocess = addCaptureSamples;
    state.captureSource.connect(state.captureProcessor);
    state.captureProcessor.connect(state.captureGain);
    state.captureGain.connect(state.captureContext.destination);
  }

  function setCountdown(text) {
    $('soundBankCountdown').textContent = text;
  }

  function wait(milliseconds) {
    return new Promise(resolve => {
      state.countdownResolve = resolve;
      state.countdownTimer = setTimeout(() => {
        state.countdownTimer = 0;
        state.countdownResolve = null;
        resolve();
      }, milliseconds);
    });
  }

  function cancelCountdown() {
    clearTimeout(state.countdownTimer);
    state.countdownTimer = 0;
    const resolve = state.countdownResolve;
    state.countdownResolve = null;
    resolve?.();
  }

  function runCaptureClock() {
    const item = currentItem();
    if (!item) return;
    state.capturing = true;
    state.recordingPaused = false;
    state.captureStartedAt = performance.now();
    $('soundBankPause').textContent = 'Ⅱ Pause micro';
    $('soundBankFinish').disabled = state.durationMode === 'fixed';
    setStatus(`Enregistrement de « ${item.name} » en cours.`);
    renderItems();
    const check = () => {
      if (!state.capturing) return;
      const elapsed = state.elapsedMs + performance.now() - state.captureStartedAt;
      setCountdown(`${formatTime(elapsed)} · ENREGISTREMENT`);
      if (state.durationMode === 'fixed') {
        const duration = item.durationSeconds || Number($('soundBankFixedDuration').value) || 3;
        if (elapsed >= duration * 1000) {
          void finishRecording();
          return;
        }
      }
      state.recordingTimer = setTimeout(check, 100);
    };
    check();
  }

  async function countdownAndRecord() {
    const item = currentItem();
    if (!item || !state.sessionActive || state.paused) return;
    renderItems();
    for (let seconds = 3; seconds > 0; seconds--) {
      if (!state.sessionActive || state.paused) return;
      setCountdown(`PRÊT… ${seconds}`);
      await wait(1000);
    }
    if (!state.sessionActive || state.paused) return;
    setCountdown('ENREGISTREMENT');
    state.captureChunks = [];
    state.elapsedMs = 0;
    runCaptureClock();
  }

  function stopCaptureClock() {
    if (state.capturing) {
      state.elapsedMs += performance.now() - state.captureStartedAt;
      state.captureStartedAt = 0;
    }
    state.capturing = false;
    clearTimeout(state.recordingTimer);
    state.recordingTimer = 0;
  }

  function wavFromBuffer(buffer, startMs = 0, endMs = buffer.duration * 1000) {
    const startFrame = Math.max(0, Math.min(buffer.length - 1, Math.floor(startMs / 1000 * buffer.sampleRate)));
    const endFrame = Math.max(startFrame + 1, Math.min(buffer.length, Math.ceil(endMs / 1000 * buffer.sampleRate)));
    const frameCount = endFrame - startFrame;
    const channels = buffer.numberOfChannels;
    const bytesPerSample = 2;
    const blockAlign = channels * bytesPerSample;
    const dataBytes = frameCount * blockAlign;
    const output = new ArrayBuffer(44 + dataBytes);
    const view = new DataView(output);
    const writeText = (offset, text) => {
      for (let index = 0; index < text.length; index++) view.setUint8(offset + index, text.charCodeAt(index));
    };
    writeText(0, 'RIFF');
    view.setUint32(4, 36 + dataBytes, true);
    writeText(8, 'WAVE');
    writeText(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, channels, true);
    view.setUint32(24, buffer.sampleRate, true);
    view.setUint32(28, buffer.sampleRate * blockAlign, true);
    view.setUint16(32, blockAlign, true);
    view.setUint16(34, 16, true);
    writeText(36, 'data');
    view.setUint32(40, dataBytes, true);
    let offset = 44;
    for (let frame = startFrame; frame < endFrame; frame++) {
      for (let channel = 0; channel < channels; channel++) {
        const sample = Math.max(-1, Math.min(1, buffer.getChannelData(channel)[frame]));
        view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
        offset += bytesPerSample;
      }
    }
    return new Blob([output], { type: 'audio/wav' });
  }

  async function finishRecording({ advance = true } = {}) {
    if (!state.capturing && !state.recordingPaused) return;
    stopCaptureClock();
    const chunks = state.captureChunks;
    state.captureChunks = [];
    if (!chunks.length) {
      state.sessionActive = false;
      state.paused = false;
      state.recordingPaused = false;
      setCountdown('ENREGISTREMENT VIDE');
      setStatus('Aucun son capturé. Vérifie le micro et refais cette prise.', true);
      await releaseMicrophone();
      renderItems();
      return;
    }
    const samples = new Float32Array(chunks.reduce((count, chunk) => count + chunk.length, 0));
    let cursor = 0;
    for (const chunk of chunks) {
      samples.set(chunk, cursor);
      cursor += chunk.length;
    }
    const sampleRate = state.captureContext.sampleRate;
    const monoBuffer = new AudioBuffer({ length: samples.length, numberOfChannels: 1, sampleRate });
    monoBuffer.copyToChannel(samples, 0);
    const blob = wavFromBuffer(monoBuffer);
    const item = currentItem();
    item.clipBlob = blob;
    item.durationMs = Math.round(samples.length / sampleRate * 1000);
    item.done = true;
    const wasRecordingPaused = state.recordingPaused;
    state.recordingPaused = false;
    if (wasRecordingPaused) {
      state.sessionActive = true;
      state.paused = false;
    }
    state.displayedDurationMs = item.durationMs;
    try {
      await saveSession();
      await showRecordedClip(item);
      renderItems();
      setStatus(`« ${item.name} » enregistré. ${item.fileName}.wav est prêt.`);
    } catch (error) {
      setStatus(`Le son a été enregistré, mais sa sauvegarde a échoué : ${error.message}`, true);
    }
    $('soundBankPause').textContent = 'Ⅱ Pause session';
    setCountdown(`SON ${state.index + 1} ENREGISTRÉ`);
    const shouldReview = $('soundBankReviewEach').checked;
    if (!advance || shouldReview || state.index >= state.items.length - 1) {
      state.sessionActive = false;
      state.paused = true;
      state.awaitingReview = shouldReview && state.index < state.items.length - 1;
      if (state.awaitingReview) setStatus('Vérifie ou refais le son, puis continue vers le suivant.');
      else if (state.index === state.items.length - 1) setStatus('Liste terminée. Tu peux écouter, refaire une prise ou exporter les sons.');
      await releaseMicrophone();
      renderItems();
      return;
    }
    const gap = Math.max(0, Math.min(10, Number($('soundBankGap').value) || 0));
    setCountdown(`PAUSE ${gap} s`);
    await wait(gap * 1000);
    if (state.sessionActive && !state.paused) {
      state.index++;
      await saveSession();
      renderItems();
      await countdownAndRecord();
    } else {
      state.awaitingReview = true;
      renderItems();
    }
  }

  async function startSession({ sameItem = false } = {}) {
    if (!state.items.length || state.capturing || state.countdownTimer) return;
    state.durationMode = $('soundBankDurationMode').value;
    state.sessionActive = true;
    state.paused = false;
    state.awaitingReview = false;
    try {
      await prepareMicrophone();
      if (!sameItem && currentItem()?.done) {
        const confirmed = confirm(`Remplacer l’enregistrement de « ${currentItem().name} » ?`);
        if (!confirmed) {
          state.sessionActive = false;
          await releaseMicrophone();
          renderItems();
          return;
        }
      }
      if (currentItem()?.done) {
        currentItem().clipBlob = null;
        currentItem().done = false;
        queueSave();
      }
      renderItems();
      await countdownAndRecord();
    } catch (error) {
      state.sessionActive = false;
      state.paused = false;
      setStatus(`Impossible de démarrer la session : ${error.message}`, true);
      await releaseMicrophone();
      renderItems();
    }
  }

  async function togglePause() {
    if (state.capturing) {
      stopCaptureClock();
      state.paused = true;
      state.sessionActive = false;
      state.recordingPaused = true;
      $('soundBankPause').textContent = '▶ Reprendre';
      setCountdown('ENREGISTREMENT EN PAUSE');
      setStatus('Enregistrement en pause. Reprends ou termine cette prise.');
      renderItems();
      return;
    }
    if (state.paused) {
      state.paused = false;
      if (state.recordingPaused) {
        state.sessionActive = true;
        runCaptureClock();
        return;
      }
      if (state.awaitingReview) {
        state.awaitingReview = false;
        if (state.index < state.items.length - 1) state.index++;
        await saveSession();
        renderItems();
        if (state.sessionActive) await countdownAndRecord();
        else await startSession();
      } else {
        try {
          await prepareMicrophone();
          state.sessionActive = true;
          $('soundBankPause').textContent = 'Ⅱ Pause session';
          await countdownAndRecord();
        } catch (error) {
          state.sessionActive = false;
          setStatus(`Impossible de reprendre : ${error.message}`, true);
          await releaseMicrophone();
          renderItems();
        }
      }
      return;
    }
    if (state.sessionActive) {
      state.paused = true;
      state.sessionActive = false;
      cancelCountdown();
      setCountdown('SESSION EN PAUSE');
      setStatus('Session en pause. Le son déjà enregistré est conservé.');
      await releaseMicrophone();
      renderItems();
    }
  }

  async function redoCurrent() {
    if (state.capturing || state.countdownTimer) {
      setStatus('Attends la fin du compte à rebours ou termine le son en cours.', true);
      return;
    }
    const item = currentItem();
    if (!item) return;
    item.clipBlob = null;
    item.done = false;
    item.durationMs = 0;
    state.currentDisplayBlob = null;
    $('soundBankClipAudio').pause();
    $('soundBankClipAudio').removeAttribute('src');
    $('soundBankClipAudio').hidden = true;
    state.awaitingReview = false;
    state.paused = false;
    queueSave();
    if (state.mediaStream) {
      state.sessionActive = true;
      renderItems();
      await countdownAndRecord();
    } else {
      await startSession({ sameItem: true });
    }
  }

  async function continueAfterReview() {
    state.awaitingReview = false;
    state.paused = false;
    if (state.index >= state.items.length - 1) return;
    state.index++;
    await saveSession();
    try {
      await prepareMicrophone();
      state.sessionActive = true;
      renderItems();
      await countdownAndRecord();
    } catch (error) {
      state.sessionActive = false;
      setStatus(`Impossible de reprendre : ${error.message}`, true);
      await releaseMicrophone();
    }
  }

  async function releaseMicrophone() {
    if (state.captureProcessor) {
      state.captureProcessor.onaudioprocess = null;
      try { state.captureProcessor.disconnect(); } catch (error) { console.error('Déconnexion du micro impossible.', error); }
    }
    try { state.captureSource?.disconnect(); } catch (error) { console.error('Déconnexion de la source micro impossible.', error); }
    try { state.captureGain?.disconnect(); } catch (error) { console.error('Déconnexion du gain micro impossible.', error); }
    state.captureProcessor = null;
    state.captureSource = null;
    state.captureGain = null;
    state.mediaStream?.getTracks().forEach(track => track.stop());
    state.mediaStream = null;
    if (state.captureContext && state.captureContext.state !== 'closed') {
      await state.captureContext.close();
    }
    state.captureContext = null;
  }

  async function showRecordedClip(item) {
    if (!(item.clipBlob instanceof Blob)) return;
    if (state.currentDisplayBlob === item.clipBlob) return;
    if (state.audioUrl) URL.revokeObjectURL(state.audioUrl);
    state.audioUrl = URL.createObjectURL(item.clipBlob);
    state.currentDisplayBlob = item.clipBlob;
    const audio = $('soundBankClipAudio');
    audio.src = state.audioUrl;
    audio.hidden = false;
    const decoded = await decodeAudioBlob(item.clipBlob);
    state.displayedPeaks = decoded.peaks;
    state.displayedDurationMs = item.durationMs || Math.round(decoded.buffer.duration * 1000);
    state.selectionStartMs = 0;
    state.selectionEndMs = state.displayedDurationMs;
    drawWaveform();
  }

  async function loadSource(file) {
    if (!file) return;
    $('soundBankSourceStatus').textContent = `Lecture et analyse de ${file.name}…`;
    try {
      const decoded = await decodeAudioBlob(file);
      if (state.items.some(item => item.done) &&
          !confirm('Remplacer la source audio ? Les segments déjà découpés de cette liste seront effacés.')) {
        $('soundBankSourceFile').value = '';
        return;
      }
      if (state.sourceUrl) URL.revokeObjectURL(state.sourceUrl);
      state.sourceBlob = file;
      state.sourceUrl = URL.createObjectURL(file);
      state.sourceBuffer = decoded.buffer;
      state.sourceDurationMs = Math.round(decoded.buffer.duration * 1000);
      state.sourcePeaks = decoded.peaks;
      $('soundBankSourceAudio').src = state.sourceUrl;
      $('soundBankSourceStatus').textContent = `${file.name} · ${formatTime(state.sourceDurationMs)} · ${decoded.buffer.numberOfChannels} canal(aux)`;
      for (const [index, item] of state.items.entries()) {
        item.startMs = Math.round(index / state.items.length * state.sourceDurationMs);
        item.endMs = Math.round((index + 1) / state.items.length * state.sourceDurationMs);
        item.done = false;
        item.clipBlob = null;
        item.durationMs = 0;
      }
      if (state.items.length) {
        state.index = 0;
        setMode('cut');
        await saveSession();
        renderItems();
        $('soundBankPreparation').open = state.mode === 'cut' && !state.sourceBlob;
      }
      setStatus('Glisse sur l’onde pour ajuster le passage du premier nom.');
    } catch (error) {
      state.sourceBlob = null;
      $('soundBankSourceStatus').textContent = `Fichier non décodable : ${error.message} Essaie un WAV ou MP3 standard dans Chrome/Edge.`;
      setStatus(`Impossible de lire ce fichier audio : ${error.message}`, true);
    }
  }

  function seekSourceToSelection() {
    const audio = $('soundBankSourceAudio');
    const item = currentItem();
    if (!item || !state.sourceUrl) return;
    audio.pause();
    audio.currentTime = item.startMs / 1000;
    audio.play().catch(error => setStatus(`Lecture impossible : ${error.message}`, true));
    const stopWhenFinished = () => {
      if (audio.currentTime >= item.endMs / 1000) {
        audio.pause();
        audio.removeEventListener('timeupdate', stopWhenFinished);
      }
    };
    audio.addEventListener('timeupdate', stopWhenFinished);
  }

  async function saveSelectedSegment() {
    const item = currentItem();
    if (!item || !state.sourceBlob || item.endMs - item.startMs < 100) return;
    try {
      if (!state.sourceBuffer) throw Error('Recharge le fichier source avant de créer le segment.');
      item.clipBlob = wavFromBuffer(state.sourceBuffer, item.startMs, item.endMs);
      item.durationMs = Math.round(item.endMs - item.startMs);
      item.done = true;
      await saveSession();
      await showRecordedClip(item);
      setStatus(`Segment enregistré sous ${item.fileName}.wav.`);
      renderItems();
      if (state.index < state.items.length - 1) {
        state.index++;
        const next = currentItem();
        if (!(next.startMs < next.endMs)) {
          next.startMs = item.endMs;
          next.endMs = Math.min(state.sourceDurationMs, next.startMs + Math.max(100, item.durationMs));
        }
        await saveSession();
        renderItems();
      }
    } catch (error) {
      setStatus(`Impossible de créer le segment : ${error.message}`, true);
    }
  }

  async function skipSegment() {
    if (state.index >= state.items.length - 1) return;
    state.index++;
    await saveSession();
    renderItems();
  }

  function crc32(bytes) {
    let crc = -1;
    for (const byte of bytes) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit++) {
        crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
      }
    }
    return (crc ^ -1) >>> 0;
  }

  async function createZip(files) {
    const encoder = new TextEncoder();
    const localParts = [];
    const centralParts = [];
    let offset = 0;
    const date = new Date();
    const dosTime = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
    const dosDate = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
    for (const file of files) {
      const name = encoder.encode(file.name);
      const data = new Uint8Array(await file.blob.arrayBuffer());
      const checksum = crc32(data);
      const local = new ArrayBuffer(30);
      const localView = new DataView(local);
      localView.setUint32(0, 0x04034b50, true);
      localView.setUint16(4, 20, true);
      localView.setUint16(6, 0x0800, true);
      localView.setUint16(8, 0, true);
      localView.setUint16(10, dosTime, true);
      localView.setUint16(12, dosDate, true);
      localView.setUint32(14, checksum, true);
      localView.setUint32(18, data.length, true);
      localView.setUint32(22, data.length, true);
      localView.setUint16(26, name.length, true);
      localView.setUint16(28, 0, true);
      localParts.push(local, name, data);
      const central = new ArrayBuffer(46);
      const centralView = new DataView(central);
      centralView.setUint32(0, 0x02014b50, true);
      centralView.setUint16(4, 20, true);
      centralView.setUint16(6, 20, true);
      centralView.setUint16(8, 0x0800, true);
      centralView.setUint16(10, 0, true);
      centralView.setUint16(12, dosTime, true);
      centralView.setUint16(14, dosDate, true);
      centralView.setUint32(16, checksum, true);
      centralView.setUint32(20, data.length, true);
      centralView.setUint32(24, data.length, true);
      centralView.setUint16(28, name.length, true);
      centralView.setUint16(30, 0, true);
      centralView.setUint16(32, 0, true);
      centralView.setUint16(34, 0, true);
      centralView.setUint16(36, 0, true);
      centralView.setUint32(38, 0, true);
      centralView.setUint32(42, offset, true);
      centralParts.push(central, name);
      offset += 30 + name.length + data.length;
    }
    const centralSize = centralParts.reduce((total, part) => total + part.byteLength, 0);
    const end = new ArrayBuffer(22);
    const endView = new DataView(end);
    endView.setUint32(0, 0x06054b50, true);
    endView.setUint16(4, 0, true);
    endView.setUint16(6, 0, true);
    endView.setUint16(8, files.length, true);
    endView.setUint16(10, files.length, true);
    endView.setUint32(12, centralSize, true);
    endView.setUint32(16, offset, true);
    endView.setUint16(20, 0, true);
    return new Blob([...localParts, ...centralParts, end], { type: 'application/zip' });
  }

  async function exportZip() {
    const files = state.items
      .filter(item => item.done && item.clipBlob instanceof Blob)
      .map(item => ({ name: `${safeFileBase(item.fileName)}.wav`, blob: item.clipBlob }));
    if (!files.length) return;
    const names = new Set();
    for (const file of files) {
      const base = file.name.toLocaleLowerCase('fr-FR');
      if (names.has(base)) throw Error(`Nom de fichier en double : ${file.name}`);
      names.add(base);
    }
    const blob = await createZip(files);
    downloadBlob(blob, `studio-wa-sons-${new Date().toISOString().slice(0, 10)}.zip`);
    setStatus(`${files.length} fichier(s) WAV exporté(s) dans une archive ZIP.`);
  }

  function downloadBlob(blob, fileName) {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = fileName;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }

  async function loadNames() {
    try {
      let json = $('soundBankJsonText').value.trim();
      const file = $('soundBankJsonFile').files?.[0];
      if (file) json = await file.text();
      if (!json) throw Error('Choisis un fichier JSON ou colle son contenu.');
      const nextItems = decodeNameList(json);
      if (state.items.some(item => item.done) && !confirm('Remplacer la liste actuelle ? Les sons déjà enregistrés de cette session seront effacés.')) return;
      state.items = nextItems;
      state.index = 0;
      state.awaitingReview = false;
      $('soundBankPreparation').open = state.mode === 'cut' && !state.sourceBlob;
      await saveSession();
      renderItems();
      setStatus(`${nextItems.length} nom(s) chargé(s).`);
      if (state.sourceBlob) {
        for (const [index, item] of state.items.entries()) {
          item.startMs = Math.round(index / state.items.length * state.sourceDurationMs);
          item.endMs = Math.round((index + 1) / state.items.length * state.sourceDurationMs);
        }
        setMode('cut');
        await saveSession();
        renderItems();
        $('soundBankPreparation').open = false;
      }
    } catch (error) {
      setStatus(`Liste JSON invalide : ${error.message}`, true);
    }
  }

  function attachEvents() {
    $('soundBankRecordMode').addEventListener('click', () => setMode('record'));
    $('soundBankCutMode').addEventListener('click', () => setMode('cut'));
    $('soundBankLoadJson').addEventListener('click', () => void loadNames());
    $('soundBankDurationMode').addEventListener('change', () => {
      state.durationMode = $('soundBankDurationMode').value;
      $('soundBankFinish').disabled = state.durationMode === 'fixed';
      $('soundBankRecordSettings').classList.toggle(
        'sound-bank-record-settings-fixed',
        state.durationMode === 'fixed',
      );
    });
    $('soundBankBack').addEventListener('click', () => {
      window.openAfficheTool('texte');
    });
    $('soundBankStart').addEventListener('click', () => void startSession());
    $('soundBankPause').addEventListener('click', () => void togglePause());
    $('soundBankFinish').addEventListener('click', () => void finishRecording());
    $('soundBankRedo').addEventListener('click', () => void redoCurrent());
    $('soundBankContinue').addEventListener('click', () => void continueAfterReview());
    $('soundBankExport').addEventListener('click', () => {
      exportZip().catch(error => setStatus(`Export ZIP impossible : ${error.message}`, true));
    });
    $('soundBankSourceFile').addEventListener('change', event => void loadSource(event.target.files?.[0]));
    $('soundBankPlaySelection').addEventListener('click', seekSourceToSelection);
    $('soundBankSaveSegment').addEventListener('click', () => void saveSelectedSegment());
    $('soundBankSkipSegment').addEventListener('click', () => void skipSegment());
    $('soundBankTrimStart').addEventListener('input', event => {
      const end = Number($('soundBankTrimEnd').value);
      updateWaveSelection(Math.min(Number(event.target.value), end - 100), end);
    });
    $('soundBankTrimEnd').addEventListener('input', event => {
      const start = Number($('soundBankTrimStart').value);
      updateWaveSelection(start, Math.max(Number(event.target.value), start + 100));
    });
    $('soundBankFileName').addEventListener('input', event => {
      const item = currentItem();
      if (!item) return;
      item.fileName = safeFileBase(event.target.value);
      $('soundBankFileNamePreview').textContent = `${item.fileName}.wav`;
      queueSave();
      const filename = document.querySelector(`.sound-bank-item[data-sound-bank-index="${state.index}"] .sound-bank-item-file`);
      if (filename) filename.textContent = `${item.fileName}.wav`;
    });
    $('soundBankFileName').addEventListener('blur', event => {
      const item = currentItem();
      if (!item) return;
      item.fileName = uniqueFileBase(event.target.value, item);
      event.target.value = item.fileName;
      const filename = document.querySelector(`.sound-bank-item[data-sound-bank-index="${state.index}"] .sound-bank-item-file`);
      if (filename) filename.textContent = `${item.fileName}.wav`;
      setStatus(`Nom de fichier : ${item.fileName}.wav`);
      queueSave();
    });
    const canvas = $('soundBankWaveform');
    canvas.addEventListener('pointerdown', event => {
      if (!state.displayedDurationMs || event.button !== 0 || state.capturing) return;
      const bounds = canvas.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width));
      state.pointerStart = Math.round(ratio * state.displayedDurationMs);
      canvas.setPointerCapture(event.pointerId);
    });
    canvas.addEventListener('pointermove', event => {
      if (state.pointerStart === null) return;
      const bounds = canvas.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width));
      updateWaveSelection(state.pointerStart, Math.round(ratio * state.displayedDurationMs));
    });
    const endSelection = event => {
      if (state.pointerStart === null) return;
      const bounds = canvas.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width));
      updateWaveSelection(state.pointerStart, Math.round(ratio * state.displayedDurationMs));
      state.pointerStart = null;
    };
    canvas.addEventListener('pointerup', endSelection);
    canvas.addEventListener('pointercancel', () => { state.pointerStart = null; });
    $('soundBankSourceAudio').addEventListener('timeupdate', event => {
      const audio = event.currentTarget;
      if (state.mode === 'cut' && audio.currentTime * 1000 >= state.selectionEndMs) audio.pause();
    });
    window.addEventListener('beforeunload', event => {
      if (!state.capturing && !state.countdownTimer) return;
      event.preventDefault();
      event.returnValue = '';
    });
  }

  async function initialize() {
    attachEvents();
    try {
      await openSoundBankDatabase();
      const saved = await readSession();
      if (Array.isArray(saved?.items)) {
        state.items = saved.items.filter(item =>
          item && typeof item.name === 'string' && typeof item.fileName === 'string',
        );
        state.index = Math.min(Math.max(0, Number(saved.index) || 0), Math.max(0, state.items.length - 1));
        if (state.items.length) $('soundBankPreparation').open = false;
      }
      renderItems();
      if (state.items.length) setStatus('Session locale restaurée. Les sons restent sur cet appareil.');
    } catch (error) {
      setStatus(`Stockage local indisponible : ${error.message}`, true);
      $('soundBankLoadJson').disabled = true;
    }
  }

  initialize();
})();
