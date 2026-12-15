(() => {
  "use strict";

  const QUESTIONS = window.QUESTIONS || [];
  const STORAGE_KEY = "session_english_500_v1";

  // Persistent state
  let store = loadStore();

  // Active quiz session state
  let session = null;
  let timerInterval = null;
  let autoNextTimeout = null;
  let lastSessionConfig = null;
  let currentReviewFilter = "wrong";

  function defaultStore() {
    return {
      mastered: {},     // id -> true
      mistakes: {},     // id -> true
      bookmarks: {},    // id -> true
      theme: "light",
      autoNext: false,
      shuffleOptions: true,
    };
  }

  function loadStore() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultStore();
      const parsed = JSON.parse(raw);
      return Object.assign(defaultStore(), parsed);
    } catch {
      return defaultStore();
    }
  }

  function saveStore() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
    } catch {
      // ignore quota errors
    }
  }

  function shuffle(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function isCorrectAnswer(question, chosenText) {
    if (chosenText == null) return false;
    return chosenText.trim() === question.answer.trim();
  }

  function formatTime(totalSec) {
    const s = Math.max(0, Math.floor(totalSec));
    const mins = Math.floor(s / 60);
    const secs = s % 60;
    return `${mins}:${String(secs).padStart(2, "0")}`;
  }

  // DOM helpers
  const $ = (id) => document.getElementById(id);

  const views = {
    dashboard: $("view-dashboard"),
    blocks: $("view-blocks"),
    catalog: $("view-catalog"),
    quiz: $("view-quiz"),
    results: $("view-results"),
  };

  function showView(name) {
    Object.entries(views).forEach(([k, el]) => {
      el.classList.toggle("active", k === name);
    });
    document.querySelectorAll(".nav-tab").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.view === name);
    });

    if (name !== "quiz") {
      stopTimer();
      clearAutoNext();
    }

    if (name === "dashboard") renderDashboard();
    if (name === "blocks") renderBlocks();
    if (name === "catalog") renderCatalog();

    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function applyTheme() {
    document.documentElement.setAttribute("data-theme", store.theme);
    $("themeIcon").textContent = store.theme === "dark" ? "☀️" : "🌙";
  }

  function clearAutoNext() {
    if (autoNextTimeout) {
      clearTimeout(autoNextTimeout);
      autoNextTimeout = null;
    }
  }

  function stopTimer() {
    if (timerInterval) {
      clearInterval(timerInterval);
      timerInterval = null;
    }
  }

  // ==================== DASHBOARD ====================
  function renderDashboard() {
    const total = QUESTIONS.length;
    const masteredCount = Object.keys(store.mastered).length;
    const mistakesCount = Object.keys(store.mistakes).length;
    const bookmarksCount = Object.keys(store.bookmarks).length;
    const remaining = Math.max(0, total - masteredCount);
    const pct = total ? Math.round((masteredCount / total) * 100) : 0;

    $("dashMasteryPct").textContent = `${pct}%`;
    $("dashMasteryBar").style.width = `${pct}%`;
    $("statMastered").textContent = masteredCount;
    $("statRemaining").textContent = remaining;
    $("statMistakes").textContent = mistakesCount;
    $("statBookmarks").textContent = bookmarksCount;

    $("badgeMistakesCount").textContent = `${mistakesCount} вопр.`;
    $("badgeBookmarksCount").textContent = `${bookmarksCount} вопр.`;

    $("btnStartMistakes").disabled = mistakesCount === 0;
    $("btnStartBookmarks").disabled = bookmarksCount === 0;

    $("chkAutoNext").checked = !!store.autoNext;
    $("chkShuffleOptions").checked = store.shuffleOptions !== false;

    renderTopics();
  }

  function renderTopics() {
    const topicMap = new Map();
    for (const q of QUESTIONS) {
      if (!topicMap.has(q.topic)) {
        topicMap.set(q.topic, { name: q.topic, items: [], mastered: 0 });
      }
      const entry = topicMap.get(q.topic);
      entry.items.push(q);
      if (store.mastered[q.id]) entry.mastered++;
    }

    const sorted = Array.from(topicMap.values()).sort((a, b) => b.items.length - a.items.length);
    const container = $("topicsGrid");
    container.innerHTML = sorted
      .map((t) => {
        const pct = Math.round((t.mastered / t.items.length) * 100);
        return `
          <button class="topic-card" type="button" data-topic="${escapeHtml(t.name)}">
            <div class="topic-top">
              <span class="topic-name">${escapeHtml(t.name)}</span>
              <span class="topic-count">${t.items.length}</span>
            </div>
            <div class="mini-bar"><div class="mini-bar-fill" style="width:${pct}%"></div></div>
            <div class="topic-sub">Выучено ${t.mastered} из ${t.items.length} (${pct}%)</div>
          </button>
        `;
      })
      .join("");

    container.querySelectorAll(".topic-card").forEach((btn) => {
      btn.addEventListener("click", () => {
        const topic = btn.dataset.topic;
        const list = QUESTIONS.filter((q) => q.topic === topic);
        startSession({
          mode: "practice",
          title: `Тема: ${topic}`,
          questions: shuffle(list),
        });
      });
    });
  }

  // ==================== BLOCKS OF 50 ====================
  function renderBlocks() {
    const blockSize = 50;
    const totalBlocks = Math.ceil(QUESTIONS.length / blockSize);
    const container = $("blocksGrid");
    let html = "";

    for (let b = 0; b < totalBlocks; b++) {
      const start = b * blockSize;
      const end = Math.min(QUESTIONS.length, start + blockSize);
      const slice = QUESTIONS.slice(start, end);
      let mastered = 0;
      let mistakes = 0;
      for (const q of slice) {
        if (store.mastered[q.id]) mastered++;
        if (store.mistakes[q.id]) mistakes++;
      }
      const pct = Math.round((mastered / slice.length) * 100);
      const isDone = mastered === slice.length;

      html += `
        <div class="block-card ${isDone ? "completed" : ""}">
          <div class="block-head">
            <span class="block-title">Блок ${b + 1} (#${start + 1}–${end})</span>
            <span class="block-badge">${pct}%</span>
          </div>
          <div class="mini-bar"><div class="mini-bar-fill" style="width:${pct}%"></div></div>
          <div class="block-stats">
            <span>Выучено: <strong>${mastered}/${slice.length}</strong></span>
            <span>Ошибок: <strong>${mistakes}</strong></span>
          </div>
          <button class="btn ${isDone ? "btn-secondary" : "btn-primary"}" type="button" data-block="${b}">
            ${isDone ? "Повторить блок" : "Учить блок"}
          </button>
        </div>
      `;
    }

    container.innerHTML = html;
    container.querySelectorAll("button[data-block]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.dataset.block);
        const start = idx * blockSize;
        const end = Math.min(QUESTIONS.length, start + blockSize);
        const slice = QUESTIONS.slice(start, end);
        const doShuffle = $("chkBlockShuffle").checked;
        startSession({
          mode: "practice",
          title: `Блок ${idx + 1} (#${start + 1}–${end})`,
          questions: doShuffle ? shuffle(slice) : slice,
        });
      });
    });
  }

  // ==================== CATALOG ====================
  function populateCatalogTopics() {
    const select = $("catalogTopic");
    const topics = Array.from(new Set(QUESTIONS.map((q) => q.topic))).sort();
    select.innerHTML =
      `<option value="all">Все темы (${QUESTIONS.length})</option>` +
      topics.map((t) => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`).join("");
  }

  function renderCatalog() {
    const query = $("catalogSearch").value.trim().toLowerCase();
    const topic = $("catalogTopic").value;
    const status = $("catalogStatus").value;
    const showAns = $("chkShowAnswers").checked;

    const filtered = QUESTIONS.filter((q) => {
      if (topic !== "all" && q.topic !== topic) return false;
      if (status === "mastered" && !store.mastered[q.id]) return false;
      if (status === "unmastered" && store.mastered[q.id]) return false;
      if (status === "mistakes" && !store.mistakes[q.id]) return false;
      if (status === "bookmarks" && !store.bookmarks[q.id]) return false;

      if (query) {
        const numMatch = query.replace("#", "");
        if (String(q.id) === numMatch) return true;
        const hay = `${q.question} ${q.answer} ${q.variants.join(" ")} ${q.topic}`.toLowerCase();
        return hay.includes(query);
      }
      return true;
    });

    $("catalogMeta").textContent = `Показано ${filtered.length} из ${QUESTIONS.length} вопросов`;

    const list = $("catalogList");
    if (filtered.length === 0) {
      list.innerHTML = `<div class="catalog-item">Ничего не найдено по вашему фильтру.</div>`;
      return;
    }

    list.innerHTML = filtered
      .map((q) => {
        const isStar = !!store.bookmarks[q.id];
        const statusTag = store.mistakes[q.id]
          ? `<span class="q-id-badge" style="background:var(--bad-soft);color:var(--bad)">Ошибка</span>`
          : store.mastered[q.id]
          ? `<span class="q-id-badge" style="background:var(--good-soft);color:var(--good)">Выучено</span>`
          : "";

        return `
          <div class="catalog-item">
            <div class="catalog-item-top">
              <div class="question-badges">
                <span class="q-id-badge">#${q.id}</span>
                <span class="q-topic-badge">${escapeHtml(q.topic)}</span>
                <span class="q-page-badge">стр. ${q.page}</span>
                ${statusTag}
              </div>
              <button class="bookmark-btn ${isStar ? "active" : ""}" data-cat-star="${q.id}" type="button">
                ${isStar ? "★ В избранном" : "☆ В избранное"}
              </button>
            </div>
            <div class="catalog-q">${escapeHtml(q.question)}</div>
            <div class="catalog-answer ${showAns ? "" : "blurred"}" data-reveal="${escapeHtml(q.answer)}">
              ${showAns ? `✓ Ответ: ${escapeHtml(q.answer)}` : "Нажми, чтобы показать ответ"}
            </div>
            <div class="catalog-variants">
              Варианты: ${q.variants.map((v) => escapeHtml(v)).join(" · ")}
            </div>
          </div>
        `;
      })
      .join("");

    list.querySelectorAll("[data-cat-star]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = Number(btn.dataset.catStar);
        if (store.bookmarks[id]) delete store.bookmarks[id];
        else store.bookmarks[id] = true;
        saveStore();
        renderCatalog();
      });
    });

    list.querySelectorAll(".catalog-answer.blurred").forEach((el) => {
      el.addEventListener("click", () => {
        el.classList.remove("blurred");
        el.textContent = `✓ Ответ: ${el.dataset.reveal}`;
      });
    });
  }

  // ==================== QUIZ ENGINE ====================
  function startSession(config) {
    if (!config.questions || config.questions.length === 0) {
      alert("В выбранной категории нет вопросов.");
      return;
    }

    lastSessionConfig = config;
    const shouldShuffleOpts = store.shuffleOptions !== false;

    const prepared = config.questions.map((q) => {
      const opts = shouldShuffleOpts ? shuffle(q.variants) : q.variants.slice();
      return {
        q,
        options: opts,
        chosenIndex: null,
        chosenText: null,
        isCorrect: null,
      };
    });

    session = {
      mode: config.mode, // "practice" | "exam"
      title: config.title,
      items: prepared,
      index: 0,
      startedAt: Date.now(),
      durationSec: config.durationSec || 0,
      remainingSec: config.durationSec || 0,
      finished: false,
    };

    $("quizModeTitle").textContent = session.title;
    $("questionMap").classList.add("hidden");

    if (session.mode === "exam" && session.durationSec > 0) {
      $("quizTimer").classList.remove("hidden");
      $("quizTimer").textContent = formatTime(session.remainingSec);
      startExamTimer();
    } else {
      $("quizTimer").classList.add("hidden");
      stopTimer();
    }

    showView("quiz");
    renderCurrentQuestion();
  }

  function startExamTimer() {
    stopTimer();
    timerInterval = setInterval(() => {
      if (!session || session.finished) return stopTimer();
      session.remainingSec--;
      $("quizTimer").textContent = formatTime(session.remainingSec);
      if (session.remainingSec <= 0) {
        stopTimer();
        finishSession(true);
      }
    }, 1000);
  }

  function updateQuizTopMetrics() {
    const total = session.items.length;
    const answeredCount = session.items.filter((it) => it.chosenIndex !== null).length;

    $("quizCounter").textContent = `${session.index + 1} / ${total}`;
    const pct = Math.round(((session.index + 1) / total) * 100);
    $("quizProgressBar").style.width = `${pct}%`;

    if (session.mode === "practice") {
      const good = session.items.filter((it) => it.isCorrect === true).length;
      const bad = session.items.filter((it) => it.isCorrect === false).length;
      $("quizScoreChip").classList.remove("hidden");
      $("quizWrongChip").classList.remove("hidden");
      $("quizScoreChip").textContent = `✓ ${good}`;
      $("quizWrongChip").textContent = `✕ ${bad}`;
    } else {
      $("quizScoreChip").classList.remove("hidden");
      $("quizWrongChip").classList.add("hidden");
      $("quizScoreChip").textContent = `Отвечено: ${answeredCount}/${total}`;
    }

    renderQuestionMap();
  }

  function renderQuestionMap() {
    const grid = $("questionMapGrid");
    grid.innerHTML = session.items
      .map((it, i) => {
        let cls = "map-cell";
        if (i === session.index) cls += " current";
        if (it.chosenIndex !== null) {
          if (session.mode === "practice") {
            cls += it.isCorrect ? " correct" : " wrong";
          } else {
            cls += " answered";
          }
        }
        return `<button class="${cls}" type="button" data-jump="${i}">${i + 1}</button>`;
      })
      .join("");

    grid.querySelectorAll("[data-jump]").forEach((btn) => {
      btn.addEventListener("click", () => {
        clearAutoNext();
        session.index = Number(btn.dataset.jump);
        renderCurrentQuestion();
      });
    });
  }

  function renderCurrentQuestion() {
    clearAutoNext();
    const item = session.items[session.index];
    const q = item.q;
    const isLast = session.index === session.items.length - 1;

    $("qIdBadge").textContent = `Вопрос #${q.id}`;
    $("qTopicBadge").textContent = q.topic;
    $("qPageBadge").textContent = `стр. ${q.page}`;
    $("questionText").textContent = q.question;

    updateBookmarkButton(q.id);

    const locked = session.mode === "practice" && item.chosenIndex !== null;
    const optionsEl = $("optionsList");
    optionsEl.innerHTML = item.options
      .map((optText, idx) => {
        let cls = "option-btn";
        if (session.mode === "exam") {
          if (item.chosenIndex === idx) cls += " selected";
        } else if (locked) {
          const optIsRight = isCorrectAnswer(q, optText);
          if (optIsRight) cls += " correct";
          else if (item.chosenIndex === idx) cls += " wrong";
        }
        return `
          <button class="${cls}" type="button" data-opt="${idx}" ${locked ? "disabled" : ""}>
            <span class="option-key">${idx + 1}</span>
            <span class="option-label">${escapeHtml(optText)}</span>
          </button>
        `;
      })
      .join("");

    optionsEl.querySelectorAll(".option-btn").forEach((btn) => {
      btn.addEventListener("click", () => handleSelectOption(Number(btn.dataset.opt)));
    });

    // Feedback banner in practice mode
    const banner = $("feedbackBanner");
    if (session.mode === "practice" && item.chosenIndex !== null) {
      banner.classList.remove("hidden", "good", "bad");
      if (item.isCorrect) {
        banner.classList.add("good");
        banner.textContent = `✓ Верно! Правильный ответ: ${q.answer}`;
      } else {
        banner.classList.add("bad");
        banner.textContent = `✕ Неверно. Правильный ответ: ${q.answer}`;
      }
    } else {
      banner.classList.add("hidden");
    }

    // Nav buttons
    $("btnPrevQ").disabled = session.index === 0;
    $("btnNextQ").classList.toggle("hidden", isLast);
    $("btnFinishQuiz").classList.toggle("hidden", !isLast && session.mode === "practice");
    if (session.mode === "exam") {
      $("btnFinishQuiz").classList.remove("hidden");
    }

    updateQuizTopMetrics();
  }

  function updateBookmarkButton(qId) {
    const active = !!store.bookmarks[qId];
    const btn = $("btnBookmarkQ");
    btn.classList.toggle("active", active);
    $("bookmarkIcon").textContent = active ? "★" : "☆";
  }

  function handleSelectOption(optIndex) {
    if (!session || session.finished) return;
    const item = session.items[session.index];
    if (session.mode === "practice" && item.chosenIndex !== null) return;

    const chosenText = item.options[optIndex];
    const right = isCorrectAnswer(item.q, chosenText);

    item.chosenIndex = optIndex;
    item.chosenText = chosenText;
    item.isCorrect = right;

    if (session.mode === "practice") {
      recordAnswerToStore(item.q.id, right);
      renderCurrentQuestion();

      if (right && store.autoNext && session.index < session.items.length - 1) {
        autoNextTimeout = setTimeout(() => {
          session.index++;
          renderCurrentQuestion();
        }, 550);
      }
    } else {
      // Exam mode: just mark selected without revealing correctness
      renderCurrentQuestion();
    }
  }

  function recordAnswerToStore(qId, isRight) {
    if (isRight) {
      store.mastered[qId] = true;
      delete store.mistakes[qId];
    } else {
      store.mistakes[qId] = true;
    }
    saveStore();
  }

  function finishSession(forcedByTimer = false) {
    if (!session || session.finished) return;

    if (session.mode === "exam" && !forcedByTimer) {
      const unanswered = session.items.filter((it) => it.chosenIndex === null).length;
      if (unanswered > 0) {
        const ok = confirm(`Осталось без ответа вопросов: ${unanswered}. Всё равно завершить экзамен?`);
        if (!ok) return;
      }
    }

    stopTimer();
    clearAutoNext();
    session.finished = true;

    // Record exam results to persistent store
    if (session.mode === "exam") {
      for (const it of session.items) {
        const right = isCorrectAnswer(it.q, it.chosenText);
        it.isCorrect = right;
        if (it.chosenIndex !== null) {
          recordAnswerToStore(it.q.id, right);
        } else {
          store.mistakes[it.q.id] = true;
        }
      }
      saveStore();
    }

    renderResults(forcedByTimer);
    showView("results");
  }

  // ==================== RESULTS ====================
  function getGradeInfo(pct) {
    if (pct >= 95) return { letter: "A", title: "Идеально! Ты готов на 100% 🔥", pass: true };
    if (pct >= 90) return { letter: "A-", title: "Отличный результат!", pass: true };
    if (pct >= 85) return { letter: "B+", title: "Очень хорошо!", pass: true };
    if (pct >= 80) return { letter: "B", title: "Хорошая работа!", pass: true };
    if (pct >= 75) return { letter: "B-", title: "Неплохо, но можно ещё лучше", pass: true };
    if (pct >= 70) return { letter: "C+", title: "Зачёт есть, закрепи ошибки", pass: true };
    if (pct >= 60) return { letter: "C", title: "Проходной балл, повтори ошибки", pass: true };
    if (pct >= 50) return { letter: "D", title: "На грани! Обязательно прорешай ошибки", pass: false };
    return { letter: "F", title: "Нужна ещё тренировка — ты справишься!", pass: false };
  }

  function renderResults(forcedByTimer) {
    const total = session.items.length;
    const correct = session.items.filter((it) => it.isCorrect === true).length;
    const wrong = total - correct;
    const pct = total ? Math.round((correct / total) * 100) : 0;
    const elapsedSec = Math.round((Date.now() - session.startedAt) / 1000);
    const grade = getGradeInfo(pct);

    const gradeEl = $("resGrade");
    gradeEl.textContent = grade.letter;
    gradeEl.className = `results-grade ${grade.pass ? "pass" : "fail"}`;

    $("resTitle").textContent = forcedByTimer ? "Время вышло! Результаты экзамена" : grade.title;
    $("resSubtitle").textContent = `${session.title} · Правильно ${correct} из ${total}`;

    $("resCorrect").textContent = correct;
    $("resWrong").textContent = wrong;
    $("resPct").textContent = `${pct}%`;
    $("resTime").textContent = formatTime(elapsedSec);

    $("btnRetryWrong").classList.toggle("hidden", wrong === 0);

    currentReviewFilter = wrong > 0 ? "wrong" : "all";
    document.querySelectorAll("[data-rfilter]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.rfilter === currentReviewFilter);
    });
    renderReviewList();
  }

  function renderReviewList() {
    const list = $("reviewList");
    const items =
      currentReviewFilter === "wrong"
        ? session.items.filter((it) => !it.isCorrect)
        : session.items;

    if (items.length === 0) {
      list.innerHTML = `<div class="review-item">Ошибок нет! Все ответы верные 🎉</div>`;
      return;
    }

    list.innerHTML = items
      .map((it) => {
        const q = it.q;
        const userAns = it.chosenText !== null ? it.chosenText : "Нет ответа";
        return `
          <div class="review-item ${it.isCorrect ? "" : "is-wrong"}">
            <div class="question-badges">
              <span class="q-id-badge">#${q.id}</span>
              <span class="q-topic-badge">${escapeHtml(q.topic)}</span>
            </div>
            <div class="review-q">${escapeHtml(q.question)}</div>
            <div class="review-answers">
              ${
                it.isCorrect
                  ? `<span class="ans-correct">✓ Твой ответ: ${escapeHtml(userAns)}</span>`
                  : `<span class="ans-wrong">✕ Твой ответ: ${escapeHtml(userAns)}</span>
                     <span class="ans-correct">✓ Правильный ответ: ${escapeHtml(q.answer)}</span>`
              }
            </div>
          </div>
        `;
      })
      .join("");
  }

  // ==================== EVENT LISTENERS ====================
  function bindEvents() {
    // Top navigation
    $("btnHome").addEventListener("click", () => {
      if (views.quiz.classList.contains("active") && session && !session.finished) {
        if (!confirm("Выйти из текущего теста на главную?")) return;
      }
      showView("dashboard");
    });

    document.querySelectorAll(".nav-tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (views.quiz.classList.contains("active") && session && !session.finished) {
          if (!confirm("Выйти из текущего теста?")) return;
        }
        showView(btn.dataset.view);
      });
    });

    $("btnTheme").addEventListener("click", () => {
      store.theme = store.theme === "dark" ? "light" : "dark";
      saveStore();
      applyTheme();
    });

    // Dashboard actions
    $("btnStartExam").addEventListener("click", () => {
      const count = Number($("examCount").value);
      const mins = count === 100 ? 90 : count;
      startSession({
        mode: "exam",
        title: `Экзамен (${count} вопросов)`,
        questions: shuffle(QUESTIONS).slice(0, count),
        durationSec: mins * 60,
      });
    });

    $("btnStartPractice").addEventListener("click", () => {
      const src = $("practiceSource").value;
      let list = [];
      let title = "Тренировка";

      if (src === "unmastered") {
        list = QUESTIONS.filter((q) => !store.mastered[q.id]);
        if (list.length === 0) {
          alert("Поздравляю! Все 500 вопросов уже выучены! Запускаю перемешанную тренировку всех 500.");
          list = shuffle(QUESTIONS);
        } else {
          list = shuffle(list);
        }
        title = `Невыученные вопросы (${list.length})`;
      } else if (src === "all_shuffle") {
        list = shuffle(QUESTIONS);
        title = "Все 500 (вперемешку)";
      } else if (src === "all_order") {
        list = QUESTIONS.slice();
        title = "Все 500 (по порядку)";
      } else if (src === "quick_30") {
        list = shuffle(QUESTIONS).slice(0, 30);
        title = "Быстрый сет (30 вопросов)";
      }

      startSession({ mode: "practice", title, questions: list });
    });

    $("btnStartMistakes").addEventListener("click", () => {
      const list = QUESTIONS.filter((q) => store.mistakes[q.id]);
      startSession({
        mode: "practice",
        title: `Работа над ошибками (${list.length})`,
        questions: shuffle(list),
      });
    });

    $("btnStartBookmarks").addEventListener("click", () => {
      const list = QUESTIONS.filter((q) => store.bookmarks[q.id]);
      startSession({
        mode: "practice",
        title: `Избранные вопросы (${list.length})`,
        questions: shuffle(list),
      });
    });

    // Settings
    $("chkAutoNext").addEventListener("change", (e) => {
      store.autoNext = e.target.checked;
      saveStore();
    });

    $("chkShuffleOptions").addEventListener("change", (e) => {
      store.shuffleOptions = e.target.checked;
      saveStore();
    });

    $("btnResetProgress").addEventListener("click", () => {
      if (!confirm("Точно сбросить весь прогресс, ошибки и избранное?")) return;
      const keepTheme = store.theme;
      store = defaultStore();
      store.theme = keepTheme;
      saveStore();
      renderDashboard();
    });

    // Catalog filters
    $("catalogSearch").addEventListener("input", renderCatalog);
    $("catalogTopic").addEventListener("change", renderCatalog);
    $("catalogStatus").addEventListener("change", renderCatalog);
    $("chkShowAnswers").addEventListener("change", renderCatalog);

    // Quiz controls
    $("btnExitQuiz").addEventListener("click", () => {
      if (session && !session.finished) {
        if (!confirm("Выйти из текущего теста?")) return;
      }
      showView("dashboard");
    });

    $("btnToggleMap").addEventListener("click", () => {
      $("questionMap").classList.toggle("hidden");
    });

    $("btnCloseMap").addEventListener("click", () => {
      $("questionMap").classList.add("hidden");
    });

    $("btnBookmarkQ").addEventListener("click", () => {
      if (!session) return;
      const qId = session.items[session.index].q.id;
      if (store.bookmarks[qId]) delete store.bookmarks[qId];
      else store.bookmarks[qId] = true;
      saveStore();
      updateBookmarkButton(qId);
    });

    $("btnPrevQ").addEventListener("click", () => {
      if (!session || session.index <= 0) return;
      session.index--;
      renderCurrentQuestion();
    });

    $("btnNextQ").addEventListener("click", () => {
      if (!session || session.index >= session.items.length - 1) return;
      session.index++;
      renderCurrentQuestion();
    });

    $("btnFinishQuiz").addEventListener("click", () => finishSession(false));

    // Results controls
    $("btnBackHome").addEventListener("click", () => showView("dashboard"));

    $("btnRepeatSession").addEventListener("click", () => {
      if (!lastSessionConfig) return showView("dashboard");
      const cfg = Object.assign({}, lastSessionConfig);
      if (cfg.mode === "exam") {
        cfg.questions = shuffle(QUESTIONS).slice(0, cfg.questions.length);
      } else {
        cfg.questions = shuffle(cfg.questions);
      }
      startSession(cfg);
    });

    $("btnRetryWrong").addEventListener("click", () => {
      if (!session) return;
      const wrongQs = session.items.filter((it) => !it.isCorrect).map((it) => it.q);
      if (wrongQs.length === 0) return;
      startSession({
        mode: "practice",
        title: `Ошибки прошлого теста (${wrongQs.length})`,
        questions: shuffle(wrongQs),
      });
    });

    document.querySelectorAll("[data-rfilter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        currentReviewFilter = btn.dataset.rfilter;
        document.querySelectorAll("[data-rfilter]").forEach((b) => {
          b.classList.toggle("active", b === btn);
        });
        renderReviewList();
      });
    });

    // Keyboard shortcuts inside quiz view
    document.addEventListener("keydown", (e) => {
      if (!views.quiz.classList.contains("active") || !session || session.finished) return;
      if (e.target && ["INPUT", "TEXTAREA", "SELECT"].includes(e.target.tagName)) return;

      if (e.key >= "1" && e.key <= "5") {
        const idx = Number(e.key) - 1;
        if (idx < session.items[session.index].options.length) {
          e.preventDefault();
          handleSelectOption(idx);
        }
      } else if (e.key === "ArrowRight" || e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        if (session.index < session.items.length - 1) {
          session.index++;
          renderCurrentQuestion();
        } else {
          finishSession(false);
        }
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        if (session.index > 0) {
          session.index--;
          renderCurrentQuestion();
        }
      } else if (e.key.toLowerCase() === "f") {
        e.preventDefault();
        $("btnBookmarkQ").click();
      }
    });
  }

  // Init
  applyTheme();
  populateCatalogTopics();
  bindEvents();
  renderDashboard();
})();
