
(() => {
  const KEY = "BINGO_V17_STATE";
  const HOST_PWD = "1111";
  const $ = (id) => document.getElementById(id);

  const state = {
    role: null, roomId: "", name: "", maxNum: 50, size: 5, targetLines: 1,
    drawn: [], exhausted: false, guests: {}, // guests: { peerId: [names] }
    guestClients: {}, // guestClients: { clientId: { peerId, names } }
    cards: [], // [{ owner, nums, marked, winCells, won }]
    nearNotified: false
  };

  let peer = null, conns = [], hostConn = null, guestClientId = null, lastY = 0, toastT = null;
  let hostRetryTimer = null, guestRetryTimer = null, drawing = false;

  const toast = (msg) => {
    $("toast").textContent = msg;
    $("toast").classList.add("show");
    clearTimeout(toastT);
    toastT = setTimeout(() => $("toast").classList.remove("show"), 2600);
  };

  const save = () => state.role && state.roomId && sessionStorage.setItem(KEY, JSON.stringify(state));

  const goHome = (msg) => {
    if (state.role === "guest" && hostConn?.open && guestClientId) {
      hostConn.send({ type: "LEAVE", clientId: guestClientId });
    }
    sessionStorage.removeItem(KEY);
    clearTimeout(hostRetryTimer); hostRetryTimer = null;
    clearTimeout(guestRetryTimer); guestRetryTimer = null;
    if (peer) { try { peer.destroy(); } catch {} peer = null; }
    conns = []; hostConn = null;
    Object.assign(state, { role: null, roomId: "", drawn: [], exhausted: false, guests: {}, cards: [], nearNotified: false });
    $("gameView").classList.add("hidden");
    $("lobbyView").classList.remove("hidden");
    $("winModal").classList.remove("open");
    $("confirmModal").classList.remove("open");
    if (msg) toast(msg);
  };

  window.addEventListener("scroll", () => {
    const y = window.scrollY;
    $("topBar").classList.toggle("hide-bar", y > lastY && y > 40);
    lastY = y;
  }, { passive: true });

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
    } catch { toast("此瀏覽器限制網頁全螢幕，建議「加入主畫面」開啟"); }
  };

  const makeDeck = (ownerNames) => {
    state.cards = ownerNames.map((owner) => {
      const pool = Array.from({ length: state.maxNum }, (_, i) => i + 1);
      for (let i = pool.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [pool[i], pool[j]] = [pool[j], pool[i]];
      }
      return { owner, nums: pool.slice(0, state.size * state.size), marked: [], winCells: [], won: false };
    });
    state.nearNotified = false;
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

  const evalCard = (card, indexSet) => {
    const lines = getLines(state.size), winSet = new Set();
    let complete = 0, near = false;
    lines.forEach((line) => {
      const hit = line.filter((i) => indexSet.has(i)).length;
      if (hit === state.size) { complete++; line.forEach((i) => winSet.add(i)); }
      else if (hit === state.size - 1) near = true;
    });
    return { complete, near, winSet };
  };

  // 最新開出號碼置頂，所有號碼完整顯示
  const renderChips = (box, list) => {
    const show = [...list].reverse();
    box.innerHTML = show.length ? "" : `<span class="muted">尚未開出</span>`;
    show.forEach((n, i) => {
      const s = document.createElement("span");
      s.className = "chip" + (i === 0 ? " first" : "");
      s.textContent = n;
      box.appendChild(s);
    });
  };

  const allFriendNames = () => Object.values(state.guests).flat();

  const renderHostStats = () => {
    const names = allFriendNames();
    $("friendCount").textContent = names.length;
    $("chipPool").textContent = names.length * 100;
    $("onlineList").innerHTML = names.length
      ? names.map((n) => `<span class="tag">${n}</span>`).join("")
      : `<span class="muted">尚無朋友加入</span>`;
  };

  const sendNotice = (payload) => {
    if (state.role === "host") {
      if (payload.type === "WIN") { broadcast(payload); showWin(payload); }
      else if (payload.type === "NEAR") toast(`提醒：${payload.name} 差一個號碼連線！`);
    } else if (hostConn?.open) {
      hostConn.send(payload);
      if (payload.type === "WIN") showWin(payload);
    }
  };

  const renderCards = () => {
    const wrap = $("cardsContainer");
    wrap.innerHTML = "";
    const n = state.size;
    const fs = n <= 3 ? "1.8rem" : n === 4 ? "1.5rem" : n === 5 ? "1.25rem" : "1rem";

    state.cards.forEach((c) => {
      const mSet = new Set(c.marked);
      const { complete, winSet } = evalCard(c, mSet);
      c.winCells = [...winSet];

      const panel = document.createElement("div");
      panel.className = "card";
      panel.innerHTML = `
        <div class="row-between" style="font-size:.84rem;margin-bottom:6px">
          <span>1~${state.maxNum} ｜ 目標 ${state.targetLines} 線</span>
          <span class="bold" style="color:#1d4ed8">目前：${complete} / ${state.targetLines} 線</span>
        </div>
        <div class="owner-tag">${state.role === "host" ? "主持人" : "玩家"}：${c.owner}</div>
      `;

      const grid = document.createElement("div");
      grid.className = "grid";
      grid.style.gridTemplateColumns = `repeat(${n}, 1fr)`;

      c.nums.forEach((num, idx) => {
        const cell = document.createElement("div");
        cell.className = "cell" + (mSet.has(idx) ? " marked" : "") + (winSet.has(idx) ? " win" : "");
        cell.style.fontSize = fs;
        cell.textContent = num;
        cell.onclick = () => {
          if (!state.drawn.includes(num)) {
            cell.classList.remove("shake"); void cell.offsetWidth; cell.classList.add("shake");
            return toast(`號碼 ${num} 尚未開出`);
          }
          mSet.has(idx) ? mSet.delete(idx) : mSet.add(idx);
          c.marked = [...mSet];
          const res = evalCard(c, mSet);
          c.winCells = [...res.winSet];
          save(); renderCards();

          // 差一個號碼達成目標連線，整局僅通知一次
          if (!state.nearNotified && !c.won && res.complete === state.targetLines - 1 && res.near) {
            state.nearNotified = true; save();
            toast("加油，差一個號碼了");
            sendNotice({ type: "NEAR", name: c.owner });
          }
          // 自己點選把連線點滿才算中獎
          if (res.complete >= state.targetLines && !c.won) {
            c.won = true; save();
            sendNotice({ type: "WIN", name: c.owner, lines: res.complete });
          }
        };
        grid.appendChild(cell);
      });

      panel.appendChild(grid);
      wrap.appendChild(panel);
    });
  };

  const checkTiredPlayers = () => {
    const drawnSet = new Set(state.drawn);
    const tired = state.cards.find((c) => {
      if (c.won) return false;
      const drawnIdx = new Set(c.nums.map((v, i) => (drawnSet.has(v) ? i : -1)).filter((i) => i >= 0));
      return evalCard(c, drawnIdx).complete >= state.targetLines;
    });
    if (tired) toast(`${tired.owner}，你累了嗎?`);
  };

  const renderAll = () => {
    const last = state.drawn.length ? state.drawn[state.drawn.length - 1] : "-";
    $("latestBall").textContent = last;
    $("drawnCount").textContent = state.drawn.length;
    $("remainText").textContent = `剩餘 ${Math.max(0, state.maxNum - state.drawn.length)} 球`;
    $("drawBtn").disabled = drawing || state.role !== "host" || state.exhausted || state.drawn.length >= state.maxNum;
    renderChips($("drawnList"), state.drawn);
    renderHostStats();

    if (state.role === "guest") {
      $("gDrawnCount").textContent = state.drawn.length;
      $("gLatest").textContent = last;
      renderChips($("gDrawnList"), state.drawn);
    }
    renderCards();
  };

  const showWin = ({ name, lines }) => {
    $("winTitle").textContent = `������ ${name} 連線成功！`;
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
    if (typeof QRCode !== "undefined") {
      new QRCode($("qrcode"), { text: url.toString(), width: 136, height: 136 });
    } else {
      $("qrcode").textContent = "QR Code 載入失敗，請使用房號加入";
    }

    const isHost = state.role === "host";
    $("hostStats").classList.toggle("hidden", !isHost);
    $("hostTabs").classList.toggle("hidden", !isHost);
    $("machineView").classList.toggle("hidden", !isHost);
    $("cardView").classList.toggle("hidden", isHost);
    $("guestDrawnCard").classList.toggle("hidden", isHost);
    $("roleText").textContent = `${isHost ? "主持人" : "玩家"}：${state.name}（${state.roomId}）`;

    if (isHost) {
      $("dome").innerHTML = Array.from({ length: Math.min(state.maxNum, 22) }, (_, i) =>
        `<div class="mini-ball" style="left:${28 + Math.random()*95}px;top:${28 + Math.random()*95}px">${i+1}</div>`
      ).join("");
    }
    renderAll();
  };

  // 建立房間；刷新時保留房號及玩家識別資料，Peer ID 尚未釋放時自動重試
  const startHost = (restore = false) => {
    if (restore) {
      state.guests = {};
      state.guestClients = state.guestClients || {};
      Object.values(state.guestClients).forEach((session) => { session.peerId = null; });
      enterGameUI();
      save();
    } else {
      const name = $("nameInput").value.trim();
      const pwd = $("pwdInput").value.trim();
      if (!name) return toast("請先輸入暱稱");
      if (pwd !== HOST_PWD) return toast("房間密碼錯誤");
      const maxNum = +$("maxNumInput").value || 50;
      const size = +$("sizeSelect").value || 5;
      const targetLines = +$("linesInput").value || 1;
      if (maxNum < size * size) return toast(`結束數字不可小於 ${size * size}`);
      Object.assign(state, { role: "host", name, maxNum, size, targetLines, drawn: [], exhausted: false, guests: {}, guestClients: {} });
      makeDeck([name]);
      state.roomId = String(Math.floor(1000 + Math.random() * 9000));
      save();
    }

    const bindHostPeer = () => {
      if (peer) { try { peer.destroy(); } catch {} }
      peer = new Peer(state.roomId);
      const thisPeer = peer;
      thisPeer.on("open", () => {
        if (peer !== thisPeer) return;
        clearTimeout(hostRetryTimer); hostRetryTimer = null;
        $("dot").classList.remove("off");
        enterGameUI(); save();
      });
      thisPeer.on("connection", (c) => {
        if (peer !== thisPeer) return c.close();
        conns.push(c);
        c.on("data", (d) => {
          if (d.type === "JOIN") {
            const incoming = d.names || [];
            const clientId = d.clientId;
            if (!clientId) {
              c.send({ type: "NAME_TAKEN" });
              return setTimeout(() => c.close(), 150);
            }
            const existing = new Set([
              state.name,
              ...Object.entries(state.guestClients || {})
                .filter(([id]) => id !== clientId)
                .flatMap(([, session]) => session.names || [])
            ]);
            if (incoming.some((n) => existing.has(n))) {
              c.send({ type: "NAME_TAKEN" });
              return setTimeout(() => c.close(), 150);
            }
            const previous = state.guestClients[clientId];
            if (previous?.peerId && previous.peerId !== c.peer) {
              delete state.guests[previous.peerId];
              const oldConn = conns.find((x) => x.peer === previous.peerId);
              if (oldConn && oldConn !== c) oldConn.close();
            }
            state.guests[c.peer] = incoming;
            state.guestClients[clientId] = { peerId: c.peer, names: incoming };
            save(); renderHostStats();
            c.send(syncData());
            toast(`${incoming.join("、")} 加入房間`);
          } else if (d.type === "LEAVE") {
            const session = state.guestClients[d.clientId];
            if (session?.peerId === c.peer) delete state.guestClients[d.clientId];
            delete state.guests[c.peer];
            save(); renderHostStats();
          } else if (d.type === "NEAR") {
            toast(`提醒：${d.name} 差一個號碼連線！`);
          } else if (d.type === "WIN") {
            broadcast(d); showWin(d);
          }
        });
        c.on("close", () => {
          delete state.guests[c.peer];
          Object.keys(state.guestClients || {}).forEach((id) => {
            if (state.guestClients[id]?.peerId === c.peer) {
              state.guestClients[id].peerId = null;
            }
          });
          conns = conns.filter((x) => x !== c);
          save(); renderHostStats();
        });
      });
      thisPeer.on("error", (err) => {
        if (peer !== thisPeer) return;
        $("dot").classList.add("off");
        if (restore && ["unavailable-id", "server-error", "socket-error", "socket-closed"].includes(err.type)) {
          try { thisPeer.destroy(); } catch {}
          peer = null;
          clearTimeout(hostRetryTimer);
          hostRetryTimer = setTimeout(bindHostPeer, 1500);
          return;
        }
        if (!restore && err.type === "unavailable-id") {
          state.roomId = String(Math.floor(1000 + Math.random() * 9000));
          save();
          bindHostPeer();
        }
      });
      thisPeer.on("disconnected", () => {
        if (peer !== thisPeer) return;
        $("dot").classList.add("off");
        if (restore) {
          try { thisPeer.destroy(); } catch {}
          peer = null;
          clearTimeout(hostRetryTimer);
          hostRetryTimer = setTimeout(bindHostPeer, 1500);
        }
      });
    };
    bindHostPeer();
  };

  // 加入房間；刷新時先保留遊戲畫面，Host 尚未上線則持續重試
  const startGuest = (restore = false) => {
    let joinNames = [];
    if (!restore) {
      const name = $("nameInput").value.trim();
      const roomId = $("roomInput").value.trim();
      const count = +$("cardCountSelect").value || 1;
      if (!name) return toast("加入房間必須輸入暱稱");
      if (!/^\d{4}$/.test(roomId)) return toast("請輸入四位數房間號");
      joinNames = Array.from({ length: count }, (_, i) => (i === 0 ? name : `${name}${i + 1}`));
      Object.assign(state, { role: "guest", name, roomId });
      save();
    } else {
      joinNames = (state.cards || []).map((c) => c.owner);
      if (!joinNames.length) joinNames = [state.name];
      enterGameUI();
    }

    guestClientId = sessionStorage.getItem("BINGO_CLIENT_ID");
    if (!guestClientId) {
      guestClientId = (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
      sessionStorage.setItem("BINGO_CLIENT_ID", guestClientId);
    }
    if (peer) { try { peer.destroy(); } catch {} }
    peer = new Peer();
    const thisPeer = peer;

    const scheduleGuestReconnect = () => {
      if (guestRetryTimer || peer !== thisPeer) return;
      guestRetryTimer = setTimeout(() => {
        guestRetryTimer = null;
        connectHost();
      }, 1500);
    };

    const connectHost = () => {
      if (peer !== thisPeer || !thisPeer.open || hostConn?.open) return;
      const conn = thisPeer.connect(state.roomId, { reliable: true });
      hostConn = conn;
      conn.on("open", () => {
        if (hostConn !== conn) return;
        $("dot").classList.remove("off");
        conn.send({ type: "JOIN", names: joinNames, clientId: guestClientId });
      });
      conn.on("data", (d) => {
        if (d.type === "NAME_TAKEN") {
          goHome("暱稱已被使用，請更換其他暱稱後再加入");
        } else if (d.type === "SYNC") {
          const prevLen = state.drawn.length;
          Object.assign(state, { maxNum: d.maxNum, size: d.size, targetLines: d.targetLines, drawn: d.drawn || [], exhausted: !!d.exhausted });
          if (!state.cards.length) makeDeck(joinNames);
          save(); renderAll();
          if (state.drawn.length > prevLen) checkTiredPlayers();
        } else if (d.type === "ROOM_CLOSED") {
          toast("主持人已關閉房間");
          $("dot").classList.add("off");
        } else if (d.type === "WIN") {
          showWin(d);
        }
      });
      conn.on("close", () => {
        if (hostConn === conn) hostConn = null;
        $("dot").classList.add("off");
        scheduleGuestReconnect();
      });
      conn.on("error", () => {
        if (hostConn === conn) hostConn = null;
        $("dot").classList.add("off");
        scheduleGuestReconnect();
      });
    };

    thisPeer.on("open", () => {
      if (peer !== thisPeer) return;
      clearTimeout(guestRetryTimer); guestRetryTimer = null;
      if (!restore) enterGameUI();
      save();
      connectHost();
    });
    thisPeer.on("error", () => {
      if (peer === thisPeer) $("dot").classList.add("off");
    });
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
    if (drawing) return;
    if (state.role !== "host") return toast("只有主持人可以開獎");
    const available = Array.from({ length: state.maxNum }, (_, i) => i + 1)
      .filter((n) => !state.drawn.includes(n));
    if (state.exhausted || !available.length) {
      state.exhausted = true;
      save(); renderAll();
      return toast("所有號碼已開出，請開新局");
    }

    drawing = true;
    $("drawBtn").disabled = true;
    $("dome").classList.add("spin");
    setTimeout(() => {
      try {
        const index = Math.floor(Math.random() * available.length);
        state.drawn.push(available[index]);
        state.exhausted = state.drawn.length >= state.maxNum;
        save();
        renderAll();
        broadcast(syncData());
        checkTiredPlayers();
        if (state.exhausted) toast("所有號碼已開出，請開新局");
      } catch (err) {
        console.error("Bingo draw failed:", err);
        toast("開獎失敗，請重新點擊開獎");
      } finally {
        drawing = false;
        $("dome").classList.remove("spin");
        $("drawBtn").disabled = state.exhausted || state.drawn.length >= state.maxNum;
      }
    }, 340);
  };

  $("newRoundBtn").onclick = () => $("confirmModal").classList.add("open");
  $("cancelNewBtn").onclick = () => $("confirmModal").classList.remove("open");
  $("okNewBtn").onclick = () => {
    if (state.role === "host") broadcast({ type: "ROOM_CLOSED" });
    goHome("已開新局並返回首頁");
  };
  $("exitBtn").onclick = () => {
    if (state.role === "host") broadcast({ type: "ROOM_CLOSED" });
    goHome("已退出遊戲");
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

