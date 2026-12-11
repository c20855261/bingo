(() => {
  const KEY = "BINGO_V12_STATE";
  const HOST_PWD = "1111";
  const $ = (id) => document.getElementById(id);

  const state = {
    role: null, roomId: "", name: "", maxNum: 50, size: 5, targetLines: 1,
    drawn: [], exhausted: false, guests: {},
    card: [], marked: [], winCells: [], won: false
  };

  let peer = null, conns = [], hostConn = null, lastScrollY = 0, toastT = null;

  const toast = (msg) => {
    $("toast").textContent = msg;
    $("toast").classList.add("show");
    clearTimeout(toastT);
    toastT = setTimeout(() => $("toast").classList.remove("show"), 2500);
  };

  const save = () => {
    if (!state.role || !state.roomId) return;
    sessionStorage.setItem(KEY, JSON.stringify(state));
  };

  const clearAndGoHome = (msg) => {
    sessionStorage.removeItem(KEY);
    if (peer) { try { peer.destroy(); } catch {} peer = null; }
    conns = []; hostConn = null;
    Object.assign(state, { role: null, roomId: "", drawn: [], exhausted: false, guests: {}, card: [], marked: [], winCells: [], won: false });
    $("gameView").classList.add("hidden");
    $("lobbyView").classList.remove("hidden");
    $("winModal").classList.remove("open");
    $("confirmModal").classList.remove("open");
    if (msg) toast(msg);
  };

  // 滑動自動隱藏頂部列
  window.addEventListener("scroll", () => {
    const y = window.scrollY;
    $("topBar").classList.toggle("hide-bar", y > lastScrollY && y > 40);
    lastScrollY = y;
  }, { passive: true });

  // 全螢幕相容切換
  $("fsBtn").onclick = async () => {
    const doc = document, el = doc.documentElement;
    const isFs = doc.fullscreenElement || doc.webkitFullscreenElement;
    try {
      if (!isFs) {
        await (el.requestFullscreen ? el.requestFullscreen() : el.webkitRequestFullscreen?.());
        $("fsBtn").textContent = "離開全螢幕";
      } else {
        await (doc.exitFullscreen ? doc.exitFullscreen() : doc.webkitExitFullscreen?.());
        $("fsBtn").textContent = "全螢幕";
      }
    } catch {
      toast("此手機瀏覽器限制網頁全螢幕，建議使用「加入主畫面」全螢幕開啟");
    }
  };

  const genCard = () => {
    const pool = Array.from({ length: state.maxNum }, (_, i) => i + 1);
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    state.card = pool.slice(0, state.size * state.size);
    state.marked = []; state.winCells = []; state.won = false;
  };

  const getLines = (n) => {
    const lines = [];
    for (let i = 0; i < n; i++) {
      lines.push(Array.from({ length: n }, (_, c) => i * n + c));
      lines.push(Array.from({ length: n }, (_, r) => r * n + i));
    }
    lines.push(Array.from({ length: n }, (_, i) => i * n + i));
    lines.push(Array.from({ length: n }, (_, i) => i * n + (n - 1 - i)));
    return lines;
  };

  const evalLines = () => {
    const mSet = new Set(state.marked), winSet = new Set();
    let count = 0;
    getLines(state.size).forEach((line) => {
      if (line.every((i) => mSet.has(i))) { count++; line.forEach((i) => winSet.add(i)); }
    });
    state.winCells = [...winSet];
    return count;
  };

  const renderChips = (box, list) => {
    box.innerHTML = list.length ? "" : `<span class="muted">尚未開出</span>`;
    list.forEach((n, i) => {
      const s = document.createElement("span");
      s.className = "chip" + (i === list.length - 1 ? " last" : "");
      s.textContent = n;
      box.appendChild(s);
    });
  };

  const renderHostStats = () => {
    const names = Object.values(state.guests);
    $("friendCount").textContent = names.length;
    $("chipPool").textContent = names.length * 100;
    $("onlineList").innerHTML = names.length
      ? names.map((n) => `<span class="tag">${n}</span>`).join("")
      : `<span class="muted">尚無朋友加入</span>`;
  };

  const renderCard = () => {
    const n = state.size, mSet = new Set(state.marked), wSet = new Set(state.winCells);
    const linesCount = evalLines();
    $("ruleText").textContent = `1~${state.maxNum} ｜ 目標 ${state.targetLines} 線`;
    $("progressText").textContent = `目前：${linesCount} / ${state.targetLines} 線`;
    $("cardOwner").textContent = `${state.role === "host" ? "主持人" : "玩家"}：${state.name}`;

    const grid = $("grid");
    grid.style.gridTemplateColumns = `repeat(${n}, 1fr)`;
    grid.innerHTML = "";
    const fs = n <= 3 ? "1.8rem" : n === 4 ? "1.5rem" : n === 5 ? "1.25rem" : "1rem";

    state.card.forEach((num, idx) => {
      const cell = document.createElement("div");
      cell.className = "cell" + (mSet.has(idx) ? " marked" : "") + (wSet.has(idx) ? " win" : "");
      cell.style.fontSize = fs;
      cell.textContent = num;
      cell.onclick = () => {
        if (!state.drawn.includes(num)) {
          cell.classList.remove("shake"); void cell.offsetWidth; cell.classList.add("shake");
          return toast(`號碼 ${num} 尚未開出`);
        }
        mSet.has(idx) ? mSet.delete(idx) : mSet.add(idx);
        state.marked = [...mSet];
        const nowLines = evalLines();
        save(); renderCard();
        if (nowLines >= state.targetLines && !state.won) {
          state.won = true; save();
          const msg = { type: "WIN", name: state.name, lines: nowLines };
          if (state.role === "host") { broadcast(msg); showWin(msg); }
          else if (hostConn?.open) { hostConn.send(msg); showWin(msg); }
        }
      };
      grid.appendChild(cell);
    });
  };

  const renderAll = () => {
    const last = state.drawn.at(-1) ?? "-";
    $("latestBall").textContent = last;
    $("drawnCount").textContent = state.drawn.length;
    $("remainText").textContent = `剩餘 ${Math.max(0, state.maxNum - state.drawn.length)} 球`;
    $("drawBtn").disabled = state.exhausted || state.drawn.length >= state.maxNum;
    renderChips($("drawnList"), state.drawn);
    renderHostStats();

    if (state.role === "guest") {
      $("gDrawnCount").textContent = state.drawn.length;
      $("gLatest").textContent = last;
      renderChips($("gDrawnList"), state.drawn);
    }
    renderCard();
  };

  const showWin = ({ name, lines }) => {
    $("winTitle").textContent = `🎉 ${name} 連線成功！`;
    $("winDesc").textContent = `已達成 ${lines} 條連線（目標 ${state.targetLines} 條）`;
    $("winModal").classList.add("open");
  };

  const broadcast = (data) => conns.forEach((c) => c.open && c.send(data));
  const syncData = () => ({ type: "SYNC", maxNum: state.maxNum, size: state.size, targetLines: state.targetLines, drawn: state.drawn, exhausted: state.exhausted });

  const enterGameUI = () => {
    $("lobbyView").classList.add("hidden");
    $("gameView").classList.remove("hidden");
    $("roomCodeText").textContent = state.roomId;
    $("qrcode").innerHTML = "";
    const url = new URL(location.href); url.searchParams.set("room", state.roomId);
    new QRCode($("qrcode"), { text: url.toString(), width: 136, height: 136 });

    const isHost = state.role === "host";
    $("hostStats").classList.toggle("hidden", !isHost);
    $("hostTabs").classList.toggle("hidden", !isHost);
    $("machineView").classList.toggle("hidden", !isHost);
    $("cardView").classList.toggle("hidden", isHost);
    $("guestDrawnCard").classList.toggle("hidden", isHost);
    $("roleText").textContent = `${isHost ? "主持人" : "玩家"}：${state.name}（${state.roomId}）`;

    if (isHost) {
      $("dome").innerHTML = Array.from({ length: Math.min(state.maxNum, 22) }, (_, i) =>
        `<div class="mini-ball" style="left:${30 + Math.random()*95}px;top:${30 + Math.random()*95}px">${i+1}</div>`
      ).join("");
    }
    renderAll();
  };

  const startHost = (restore = false) => {
    if (!restore) {
      const name = $("nameInput").value.trim();
      const pwd = $("pwdInput").value.trim();
      if (!name) return toast("請先輸入暱稱");
      if (pwd !== HOST_PWD) return toast("房間密碼錯誤");
      const maxNum = +$("maxNumInput").value || 50, size = +$("sizeSelect").value || 5, targetLines = +$("linesInput").value || 1;
      if (maxNum < size * size) return toast(`結束數字不可小於 ${size * size}`);
      Object.assign(state, { role: "host", name, roomId: String(Math.floor(100000 + Math.random() * 900000)), maxNum, size, targetLines, drawn: [], exhausted: false, guests: {} });
      genCard();
    }
    peer = new Peer(state.roomId);
    peer.on("open", () => { $("dot").classList.remove("off"); enterGameUI(); save(); });
    peer.on("connection", (c) => {
      conns.push(c);
      c.on("data", (d) => {
        if (d.type === "JOIN" && d.name) {
          state.guests[c.peer] = d.name; save(); renderHostStats();
          c.send(syncData()); toast(`${d.name} 加入房間`);
        } else if (d.type === "WIN") { broadcast(d); showWin(d); }
      });
      c.on("close", () => { delete state.guests[c.peer]; conns = conns.filter((x) => x !== c); save(); renderHostStats(); });
    });
    peer.on("error", () => $("dot").classList.add("off"));
  };

  const startGuest = (restore = false) => {
    if (!restore) {
      const name = $("nameInput").value.trim(), roomId = $("roomInput").value.trim();
      if (!name) return toast("加入房間必須輸入暱稱");
      if (!/^\d{6}$/.test(roomId)) return toast("請輸入六位數房間號");
      Object.assign(state, { role: "guest", name, roomId });
    }
    peer = new Peer();
    const connectHost = () => {
      if (hostConn?.open) return;
      hostConn = peer.connect(state.roomId, { reliable: true });
      hostConn.on("open", () => {
        $("dot").classList.remove("off");
        hostConn.send({ type: "JOIN", name: state.name });
      });
      hostConn.on("data", (d) => {
        if (d.type === "SYNC") {
          Object.assign(state, { maxNum: d.maxNum, size: d.size, targetLines: d.targetLines, drawn: d.drawn || [], exhausted: !!d.exhausted });
          if (!state.card.length) genCard();
          save(); renderAll();
        } else if (d.type === "ROOM_CLOSED") {
          toast("主持人已關閉房間");
          $("dot").classList.add("off");
        } else if (d.type === "WIN") { showWin(d); }
      });
      hostConn.on("close", () => $("dot").classList.add("off"));
    };
    peer.on("open", () => { enterGameUI(); save(); connectHost(); });
    peer.on("error", () => $("dot").classList.add("off"));
  };

  // 事件綁定
  $("createBtn").onclick = () => startHost(false);
  $("joinBtn").onclick = () => startGuest(false);
  $("qrToggleBtn").onclick = () => $("qrBox").classList.toggle("hidden");
  $("winCloseBtn").onclick = () => $("winModal").classList.remove("open");

  $("copyBtn").onclick = async () => {
    const url = new URL(location.href); url.searchParams.set("room", state.roomId);
    try { await navigator.clipboard.writeText(url.toString()); toast("已複製加入連結"); }
    catch { prompt("複製連結：", url.toString()); }
  };

  document.querySelectorAll(".tab").forEach((t) => {
    t.onclick = () => {
      document.querySelectorAll(".tab").forEach((x) => x.classList.remove("active"));
      t.classList.add("active");
      $("machineView").classList.toggle("hidden", t.dataset.tab !== "machineView");
      $("cardView").classList.toggle("hidden", t.dataset.tab !== "cardView");
    };
  });

  $("drawBtn").onclick = () => {
    if (state.exhausted || state.drawn.length >= state.maxNum) {
      state.exhausted = true; save(); renderAll();
      return toast("本局已抽完所有號碼且無人獲勝，請按開新局重新開始");
    }
    $("drawBtn").disabled = true;
    $("dome").classList.add("spin");
    setTimeout(() => {
      $("dome").classList.remove("spin");
      const avail = Array.from({ length: state.maxNum }, (_, i) => i + 1).filter((n) => !state.drawn.includes(n));
      state.drawn.push(avail[Math.floor(Math.random() * avail.length)]);
      if (state.drawn.length >= state.maxNum) {
        state.exhausted = true;
        toast("本局已抽完所有號碼且無人獲勝，請按開新局重新開始");
      }
      save(); renderAll(); broadcast(syncData());
    }, 360);
  };

  // 開新局二次確認 & 退出遊戲（清空記憶回首頁並通知朋友房間已關閉）
  $("newRoundBtn").onclick = () => $("confirmModal").classList.add("open");
  $("cancelNewBtn").onclick = () => $("confirmModal").classList.remove("open");
  $("okNewBtn").onclick = () => {
    if (state.role === "host") broadcast({ type: "ROOM_CLOSED" });
    clearAndGoHome("已開新局，房間已關閉並返回首頁");
  };
  $("exitBtn").onclick = () => {
    if (state.role === "host") broadcast({ type: "ROOM_CLOSED" });
    clearAndGoHome("已退出遊戲");
  };

  // 重整恢復
  const raw = sessionStorage.getItem(KEY);
  if (raw) {
    try {
      const saved = JSON.parse(raw);
      if (saved?.role && saved?.roomId) {
        Object.assign(state, saved);
        state.role === "host" ? startHost(true) : startGuest(true);
        return;
      }
    } catch { sessionStorage.removeItem(KEY); }
  }

  const qRoom = new URLSearchParams(location.search).get("room");
  if (qRoom) { $("roomInput").value = qRoom; toast("已帶入房號，請輸入暱稱加入"); }
})();
