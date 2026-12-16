(() => {
  const SESSION_KEY = "BINGO_V32_SESSION";
  const RECOVERY_KEY = "BINGO_V32_GUEST_RECOVERY";
  const HOST_PWD = "1111";
  const RECOVERY_MS = 30 * 60 * 1000;
  const OFFLINE_MS = 2 * 60 * 1000;
  const JOIN_TIMEOUT_MS = 6000;
  const TIRED_INTERVAL_MS = 1600;

  const $ = (id) => document.getElementById(id);

  const state = {
    role: null,
    roomId: "",
    name: "",
    clientId: "",
    maxNum: 50,
    size: 5,
    targetLines: 1,
    drawn: [],
    exhausted: false,
    // members: { [clientId]: { names: string[], lastSeen: number } }
    members: {},
    cards: [] // { owner, nums, marked, winCells, won, nearDone, tiredDone }
  };

  let peer = null;
  let conns = [];
  let hostConn = null;
  let lastY = 0;
  let toastT = null;
  let drawing = false;
  let joining = false;
  let joinTimer = null;
  let reconnectTimer = null;
  let heartbeatTimer = null;
  let offlineCheckTimer = null;
  let tiredTimers = [];

  const toast = (msg) => {
    $("toast").textContent = msg;
    $("toast").classList.add("show");
    clearTimeout(toastT);
    toastT = setTimeout(() => $("toast").classList.remove("show"), 2600);
  };

  const clearTiredQueue = () => {
    tiredTimers.forEach((id) => clearTimeout(id));
    tiredTimers = [];
  };

  const saveState = () => {
    if (!state.role || !state.roomId) return;
    const payload = JSON.stringify(state);
    sessionStorage.setItem(SESSION_KEY, payload);
    if (state.role === "guest") {
      localStorage.setItem(RECOVERY_KEY, JSON.stringify({
        savedAt: Date.now(),
        expiresAt: Date.now() + RECOVERY_MS,
        data: state
      }));
    }
  };

  const clearStorage = () => {
    sessionStorage.removeItem(SESSION_KEY);
    if (state.role === "guest" || !state.role) {
      localStorage.removeItem(RECOVERY_KEY);
    }
  };

  const stopTimers = () => {
    clearTimeout(joinTimer); joinTimer = null;
    clearTimeout(reconnectTimer); reconnectTimer = null;
    clearInterval(heartbeatTimer); heartbeatTimer = null;
    clearInterval(offlineCheckTimer); offlineCheckTimer = null;
    clearTiredQueue();
  };

  const resetToLobby = (msg, clearRoomMemory = true) => {
    stopTimers();
    if (clearRoomMemory) clearStorage();
    if (peer) {
      try { peer.destroy(); } catch {}
      peer = null;
    }
    conns = [];
    hostConn = null;
    drawing = false;
    joining = false;
    $("joinBtn").disabled = false;
    $("createBtn").disabled = false;

    Object.assign(state, {
      role: null,
      roomId: "",
      clientId: "",
      drawn: [],
      exhausted: false,
      members: {},
      cards: []
    });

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
    } catch {
      toast("此瀏覽器限制網頁全螢幕，建議「加入主畫面」開啟");
    }
  };

  const makeDeck = (ownerNames) => {
    state.cards = ownerNames.map((owner) => {
      const pool = Array.from({ length: state.maxNum }, (_, i) => i + 1);
      for (let i = pool.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [pool[i], pool[j]] = [pool[j], pool[i]];
      }
      return {
        owner,
        nums: pool.slice(0, state.size * state.size),
        marked: [],
        winCells: [],
        won: false,
        nearDone: false,
        tiredDone: false
      };
    });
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

  const evalCard = (indexSet) => {
    const lines = getLines(state.size), winSet = new Set();
    let complete = 0, near = false;
    lines.forEach((line) => {
      const hit = line.filter((i) => indexSet.has(i)).length;
      if (hit === state.size) {
        complete++;
        line.forEach((i) => winSet.add(i));
      } else if (hit === state.size - 1) {
        near = true;
      }
    });
    return { complete, near, winSet };
  };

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

  const allMemberEntries = () => {
    const now = Date.now();
    const list = [];
    Object.entries(state.members || {}).forEach(([cid, info]) => {
      const names = Array.isArray(info?.names) ? info.names : [];
      const offline = (now - (info?.lastSeen || 0)) > OFFLINE_MS;
      names.forEach((name) => list.push({ cid, name, offline }));
    });
    return list;
  };

  const renderHostStats = () => {
    const entries = allMemberEntries();
    $("friendCount").textContent = entries.length;
    $("chipPool").textContent = entries.length * 100;
    $("onlineList").innerHTML = entries.length
      ? entries.map((item) => {
          const label = item.offline ? `${item.name}（離線）` : item.name;
          return `<span class="tag${item.offline ? " offline" : ""}">${label}</span>`;
        }).join("")
      : `<span class="muted">尚無朋友加入</span>`;
  };

  const broadcast = (data) => {
    conns.forEach((c) => {
      if (c && c.open) {
        try { c.send(data); } catch {}
      }
    });
  };

  const syncData = () => ({
    type: "SYNC",
    maxNum: state.maxNum,
    size: state.size,
    targetLines: state.targetLines,
    drawn: state.drawn,
    exhausted: state.exhausted
  });

  const showWin = ({ name, lines }) => {
    $("winTitle").textContent = `������ ${name} 連線成功！`;
    $("winDesc").textContent = `已達成 ${lines} 條連線（目標 ${state.targetLines} 條）`;
    $("winModal").classList.add("open");
  };

  const sendNotice = (payload) => {
    if (state.role === "host") {
      if (payload.type === "WIN") {
        broadcast(payload);
        showWin(payload);
      } else if (payload.type === "NEAR") {
        toast(`提醒：${payload.name} 差一個號碼連線！`);
      }
    } else if (hostConn?.open) {
      try { hostConn.send(payload); } catch {}
      if (payload.type === "WIN") showWin(payload);
    }
  };

  const renderCards = () => {
    const wrap = $("cardsContainer");
    wrap.innerHTML = "";
    const n = state.size;
    const fs = n <= 3 ? "1.8rem" : n === 4 ? "1.5rem" : n === 5 ? "1.25rem" : "1rem";

    state.cards.forEach((c) => {
      const mSet = new Set(c.marked || []);
      const { complete, winSet } = evalCard(mSet);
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
            cell.classList.remove("shake");
            void cell.offsetWidth;
            cell.classList.add("shake");
            return toast(`號碼 ${num} 尚未開出`);
          }
          if (mSet.has(idx)) mSet.delete(idx);
          else mSet.add(idx);
          c.marked = [...mSet];

          const res = evalCard(mSet);
          c.winCells = [...res.winSet];
          saveState();
          renderCards();

          // 每張卡各自最多通知一次「差一個號碼連線」
          if (!c.nearDone && !c.won && res.complete === state.targetLines - 1 && res.near) {
            c.nearDone = true;
            saveState();
            toast(`加油，差一個號碼了（${c.owner}）`);
            sendNotice({ type: "NEAR", name: c.owner });
          }

          // 自己點選把連線點滿才算中獎
          if (res.complete >= state.targetLines && !c.won) {
            c.won = true;
            saveState();
            sendNotice({ type: "WIN", name: c.owner, lines: res.complete });
          }
        };
        grid.appendChild(cell);
      });

      panel.appendChild(grid);
      wrap.appendChild(panel);
    });
  };

  // 每張卡只通知一次「你累了嗎?」，多張符合時逐張間隔提示
  const checkTiredPlayers = () => {
    clearTiredQueue();
    const drawnSet = new Set(state.drawn);
    const targets = [];

    state.cards.forEach((c) => {
      if (c.won || c.tiredDone) return;
      const drawnIdx = new Set(
        c.nums.map((v, i) => (drawnSet.has(v) ? i : -1)).filter((i) => i >= 0)
      );
      if (evalCard(drawnIdx).complete >= state.targetLines) {
        c.tiredDone = true;
        targets.push(c.owner);
      }
    });

    if (!targets.length) return;
    saveState();

    targets.forEach((owner, idx) => {
      const timerId = setTimeout(() => {
        toast(`${owner}，你累了嗎?`);
      }, idx * TIRED_INTERVAL_MS);
      tiredTimers.push(timerId);
    });
  };

  const renderAll = (connecting = false) => {
    const last = state.drawn.length ? state.drawn[state.drawn.length - 1] : "-";
    $("latestBall").textContent = last;
    $("drawnCount").textContent = state.drawn.length;
    $("remainText").textContent = `剩餘 ${Math.max(0, state.maxNum - state.drawn.length)} 球`;
    $("drawBtn").disabled = drawing || connecting || state.role !== "host" || state.exhausted || state.drawn.length >= state.maxNum;
    renderChips($("drawnList"), state.drawn);
    renderHostStats();

    if (state.role === "guest") {
      $("gDrawnCount").textContent = state.drawn.length;
      $("gLatest").textContent = last;
      renderChips($("gDrawnList"), state.drawn);
    }
    renderCards();
  };

  const enterGameUI = (connecting = false) => {
    $("lobbyView").classList.add("hidden");
    $("gameView").classList.remove("hidden");
    $("roomCodeText").textContent = state.roomId;
    $("qrcode").innerHTML = "";
    const url = new URL(location.href);
    url.searchParams.set("room", state.roomId);
    if (typeof QRCode !== "undefined") {
      new QRCode($("qrcode"), { text: url.toString(), width: 136, height: 136 });
    }

    const isHost = state.role === "host";
    $("hostStats").classList.toggle("hidden", !isHost);
    $("hostTabs").classList.toggle("hidden", !isHost);
    $("machineView").classList.toggle("hidden", !isHost);
    $("cardView").classList.toggle("hidden", isHost);
    $("guestDrawnCard").classList.toggle("hidden", isHost);

    const statusSuffix = connecting ? "（重新連線中…）" : "";
    $("roleText").textContent = `${isHost ? "主持人" : "玩家"}：${state.name}（${state.roomId}）${statusSuffix}`;
    $("dot").classList.toggle("off", connecting);

    if (isHost && !$("dome").children.length) {
      $("dome").innerHTML = Array.from({ length: Math.min(state.maxNum, 22) }, (_, i) =>
        `<div class="mini-ball" style="left:${28 + Math.random() * 95}px;top:${28 + Math.random() * 95}px">${i + 1}</div>`
      ).join("");
    }
    renderAll(connecting);
  };

  const attachHostConnection = (c) => {
    conns.push(c);
    c.on("data", (d) => {
      if (!d || typeof d !== "object") return;
      if (d.type === "JOIN") {
        const incoming = Array.isArray(d.names) ? d.names.map((n) => String(n).trim()).filter(Boolean) : [];
        const cid = String(d.clientId || "").trim();
        if (!incoming.length || !cid) {
          try { c.send({ type: "JOIN_REJECT", reason: "加入資訊不完整" }); } catch {}
          return;
        }

        const existingNames = new Set([state.name.toLowerCase()]);
        Object.entries(state.members || {}).forEach(([otherCid, info]) => {
          if (otherCid === cid) return;
          (info?.names || []).forEach((n) => existingNames.add(String(n).toLowerCase()));
        });

        if (incoming.some((n) => existingNames.has(n.toLowerCase()))) {
          try { c.send({ type: "JOIN_REJECT", reason: "暱稱已被使用，請更換其他暱稱後再加入" }); } catch {}
          return;
        }

        const isNewJoin = !state.members[cid];
        state.members[cid] = { names: incoming, lastSeen: Date.now() };
        c._clientId = cid;
        saveState();
        renderHostStats();
        try { c.send(syncData()); } catch {}
        if (isNewJoin) toast(`${incoming.join("、")} 加入房間`);
      } else if (d.type === "HEARTBEAT") {
        const cid = String(d.clientId || c._clientId || "").trim();
        if (cid && state.members[cid]) {
          state.members[cid].lastSeen = Date.now();
          saveState();
          renderHostStats();
        }
      } else if (d.type === "LEAVE") {
        const cid = String(d.clientId || c._clientId || "").trim();
        if (cid && state.members[cid]) {
          const leftNames = state.members[cid].names || [];
          delete state.members[cid];
          saveState();
          renderHostStats();
          if (leftNames.length) toast(`${leftNames.join("、")} 已退出遊戲`);
        }
      } else if (d.type === "NEAR") {
        toast(`提醒：${d.name} 差一個號碼連線！`);
      } else if (d.type === "WIN") {
        broadcast(d);
        showWin(d);
      }
    });

    c.on("close", () => {
      conns = conns.filter((x) => x !== c);
      // 玩家保留在 members 中，若超過 2 分鐘未收到心跳則標示（離線）
      renderHostStats();
    });
  };

  const bindHostPeer = (isRestore) => {
    if (peer) {
      try { peer.destroy(); } catch {}
      peer = null;
    }
    if (!isRestore) {
      state.roomId = String(Math.floor(1000 + Math.random() * 9000));
    }
    enterGameUI(true);
    peer = new Peer(state.roomId);
    const currentPeer = peer;

    currentPeer.on("open", () => {
      if (peer !== currentPeer) return;
      enterGameUI(false);
      saveState();
    });

    currentPeer.on("connection", (c) => {
      if (peer !== currentPeer) return;
      attachHostConnection(c);
    });

    currentPeer.on("error", (err) => {
      if (peer !== currentPeer) return;
      if (!isRestore && err?.type === "unavailable-id") {
        bindHostPeer(false);
        return;
      }
      $("dot").classList.add("off");
      $("roleText").textContent = `主持人：${state.name}（${state.roomId}）（重新連線中…）`;
      clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(() => {
        if (state.role === "host" && state.roomId) bindHostPeer(true);
      }, 2500);
    });
  };

  const startHostOfflineWatcher = () => {
    clearInterval(offlineCheckTimer);
    offlineCheckTimer = setInterval(() => {
      if (state.role === "host") renderHostStats();
    }, 10000);
  };

  const startHost = (restore = false) => {
    if (!restore) {
      const name = $("nameInput").value.trim();
      const pwd = $("pwdInput").value.trim();
      if (!name) return toast("請先輸入暱稱");
      if (pwd !== HOST_PWD) return toast("房間密碼錯誤");
      const maxNum = +$("maxNumInput").value || 50;
      const size = +$("sizeSelect").value || 5;
      const targetLines = +$("linesInput").value || 1;
      if (maxNum < size * size) return toast(`結束數字不可小於 ${size * size}`);

      Object.assign(state, {
        role: "host",
        name,
        clientId: "host",
        maxNum,
        size,
        targetLines,
        drawn: [],
        exhausted: false,
        members: {},
        cards: []
      });
      makeDeck([name]);
    }

    stopTimers();
    startHostOfflineWatcher();
    bindHostPeer(restore);
  };

  const startGuestHeartbeat = () => {
    clearInterval(heartbeatTimer);
    heartbeatTimer = setInterval(() => {
      if (state.role === "guest" && hostConn?.open && state.clientId) {
        try { hostConn.send({ type: "HEARTBEAT", clientId: state.clientId }); } catch {}
      }
    }, 25000);
  };

  const connectGuestSocket = (joinNames, isInitialJoin, onInitialSuccess, onInitialFail) => {
    if (peer) {
      try { peer.destroy(); } catch {}
      peer = null;
    }
    hostConn = null;
    peer = new Peer();
    const currentPeer = peer;
    let settled = false;

    const failOnce = (msg) => {
      if (settled) return;
      settled = true;
      clearTimeout(joinTimer);
      if (isInitialJoin) {
        if (peer) { try { peer.destroy(); } catch {} peer = null; }
        joining = false;
        $("joinBtn").disabled = false;
        onInitialFail?.(msg);
      } else {
        $("dot").classList.add("off");
        $("roleText").textContent = `玩家：${state.name}（${state.roomId}）（重新連線中…）`;
        clearTimeout(reconnectTimer);
        reconnectTimer = setTimeout(() => {
          if (state.role === "guest" && state.roomId) {
            connectGuestSocket(joinNames, false);
          }
        }, 2500);
      }
    };

    if (isInitialJoin) {
      clearTimeout(joinTimer);
      joinTimer = setTimeout(() => {
        failOnce("無法連上主持人，請確認房號或主持人是否在線");
      }, JOIN_TIMEOUT_MS);
    }

    currentPeer.on("open", () => {
      if (peer !== currentPeer || settled) return;
      const conn = currentPeer.connect(state.roomId, { reliable: true });
      hostConn = conn;

      conn.on("open", () => {
        if (peer !== currentPeer || settled) return;
        try {
          conn.send({ type: "JOIN", clientId: state.clientId, names: joinNames });
        } catch {
          failOnce("無法連上主持人，請確認房號或主持人是否在線");
        }
      });

      conn.on("data", (d) => {
        if (peer !== currentPeer || !d || typeof d !== "object") return;
        if (d.type === "JOIN_REJECT") {
          settled = true;
          clearTimeout(joinTimer);
          const reason = d.reason || "暱稱已被使用，請更換其他暱稱後再加入";
          resetToLobby(reason, true);
        } else if (d.type === "SYNC") {
          const prevLen = state.drawn.length;
          Object.assign(state, {
            maxNum: d.maxNum,
            size: d.size,
            targetLines: d.targetLines,
            drawn: Array.isArray(d.drawn) ? d.drawn : [],
            exhausted: !!d.exhausted
          });
          if (!state.cards.length) {
            makeDeck(joinNames);
          }
          saveState();

          if (!settled) {
            settled = true;
            clearTimeout(joinTimer);
            joining = false;
            $("joinBtn").disabled = false;
            enterGameUI(false);
            startGuestHeartbeat();
            onInitialSuccess?.();
          } else {
            enterGameUI(false);
          }

          if (state.drawn.length > prevLen) {
            checkTiredPlayers();
          }
        } else if (d.type === "ROOM_CLOSED") {
          settled = true;
          resetToLobby("主持人已開新局／關閉房間", true);
        } else if (d.type === "WIN") {
          showWin(d);
        }
      });

      conn.on("close", () => {
        if (peer !== currentPeer) return;
        if (isInitialJoin && !settled) {
          failOnce("無法連上主持人，請確認房號或主持人是否在線");
        } else if (state.role === "guest") {
          $("dot").classList.add("off");
          $("roleText").textContent = `玩家：${state.name}（${state.roomId}）（重新連線中…）`;
          clearTimeout(reconnectTimer);
          reconnectTimer = setTimeout(() => {
            if (state.role === "guest" && state.roomId) {
              connectGuestSocket(joinNames, false);
            }
          }, 2500);
        }
      });

      conn.on("error", () => {
        failOnce("無法連上主持人，請確認房號或主持人是否在線");
      });
    });

    currentPeer.on("error", () => {
      failOnce("無法連上主持人，請確認房號或主持人是否在線");
    });
  };

  const startGuest = (restore = false) => {
    if (!restore) {
      if (joining) return;
      const name = $("nameInput").value.trim();
      const roomId = $("roomInput").value.trim();
      const count = +$("cardCountSelect").value || 1;
      if (!name) return toast("加入房間必須輸入暱稱");
      if (!/^\d{4}$/.test(roomId)) return toast("請輸入四位數房間號");

      const joinNames = Array.from({ length: count }, (_, i) => (i === 0 ? name : `${name}${i + 1}`));
      const clientId = "g_" + Math.random().toString(36).slice(2, 10) + "_" + Date.now().toString(36);

      Object.assign(state, {
        role: "guest",
        name,
        roomId,
        clientId,
        drawn: [],
        exhausted: false,
        members: {},
        cards: []
      });

      joining = true;
      $("joinBtn").disabled = true;
      toast("正在連接主持人…");

      connectGuestSocket(
        joinNames,
        true,
        () => saveState(),
        (errMsg) => {
          Object.assign(state, { role: null, roomId: "", clientId: "", cards: [] });
          toast(errMsg);
        }
      );
      return;
    }

    // 已在房間的朋友重整或切背景返回
    const joinNames = state.cards.map((c) => c.owner).filter(Boolean);
    if (!state.clientId) {
      state.clientId = "g_" + Math.random().toString(36).slice(2, 10);
    }
    stopTimers();
    enterGameUI(true);
    saveState();
    startGuestHeartbeat();
    connectGuestSocket(joinNames.length ? joinNames : [state.name], false);
  };

  $("createBtn").onclick = () => startHost(false);
  $("joinBtn").onclick = () => startGuest(false);
  $("qrToggleBtn").onclick = () => $("qrBox").classList.toggle("hidden");
  $("winCloseBtn").onclick = () => $("winModal").classList.remove("open");

  $("copyBtn").onclick = async () => {
    const url = new URL(location.href);
    url.searchParams.set("room", state.roomId);
    try {
      await navigator.clipboard.writeText(url.toString());
      toast("已複製加入連結");
    } catch {
      prompt("複製連結：", url.toString());
    }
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
    if (drawing || state.role !== "host") return;
    if (state.exhausted || state.drawn.length >= state.maxNum) {
      state.exhausted = true;
      saveState();
      renderAll(false);
      return toast("本局已抽完所有號碼且無人獲勝，請按開新局重新開始");
    }
    drawing = true;
    $("drawBtn").disabled = true;
    $("dome").classList.add("spin");
    setTimeout(() => {
      $("dome").classList.remove("spin");
      const avail = Array.from({ length: state.maxNum }, (_, i) => i + 1).filter((n) => !state.drawn.includes(n));
      if (avail.length) {
        state.drawn.push(avail[Math.floor(Math.random() * avail.length)]);
      }
      if (state.drawn.length >= state.maxNum) {
        state.exhausted = true;
        toast("本局已抽完所有號碼且無人獲勝，請按開新局重新開始");
      }
      drawing = false;
      saveState();
      renderAll(false);
      broadcast(syncData());
      checkTiredPlayers();
    }, 340);
  };

  $("newRoundBtn").onclick = () => $("confirmModal").classList.add("open");
  $("cancelNewBtn").onclick = () => $("confirmModal").classList.remove("open");
  $("okNewBtn").onclick = () => {
    if (state.role === "host") broadcast({ type: "ROOM_CLOSED" });
    resetToLobby("已開新局並返回首頁", true);
  };
  $("exitBtn").onclick = () => {
    if (state.role === "host") broadcast({ type: "ROOM_CLOSED" });
    else if (state.role === "guest" && hostConn?.open && state.clientId) {
      try { hostConn.send({ type: "LEAVE", clientId: state.clientId }); } catch {}
    }
    resetToLobby("已退出遊戲", true);
  };

  // 切回前景時自動檢查連線狀態
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    if (state.role === "host" && state.roomId) {
      if (!peer || peer.disconnected || peer.destroyed) {
        bindHostPeer(true);
      } else {
        renderHostStats();
      }
    } else if (state.role === "guest" && state.roomId) {
      if (!hostConn || !hostConn.open) {
        enterGameUI(true);
        const joinNames = state.cards.map((c) => c.owner).filter(Boolean);
        connectGuestSocket(joinNames.length ? joinNames : [state.name], false);
      } else {
        try { hostConn.send({ type: "HEARTBEAT", clientId: state.clientId }); } catch {}
      }
    }
  });

  // 頁面載入恢復：主持人用 sessionStorage；朋友優先 sessionStorage，其次 30 分鐘內 localStorage
  const tryRestore = () => {
    const rawSession = sessionStorage.getItem(SESSION_KEY);
    if (rawSession) {
      try {
        const saved = JSON.parse(rawSession);
        if (saved?.role && saved?.roomId) {
          Object.assign(state, saved);
          if (state.role === "host") startHost(true);
          else startGuest(true);
          return true;
        }
      } catch {
        sessionStorage.removeItem(SESSION_KEY);
      }
    }

    const rawRecovery = localStorage.getItem(RECOVERY_KEY);
    if (rawRecovery) {
      try {
        const rec = JSON.parse(rawRecovery);
        if (rec?.expiresAt && Date.now() <= rec.expiresAt && rec.data?.role === "guest" && rec.data?.roomId) {
          Object.assign(state, rec.data);
          startGuest(true);
          return true;
        }
        localStorage.removeItem(RECOVERY_KEY);
      } catch {
        localStorage.removeItem(RECOVERY_KEY);
      }
    }
    return false;
  };

  if (!tryRestore()) {
    const qRoom = new URLSearchParams(location.search).get("room");
    if (qRoom) {
      $("roomInput").value = qRoom;
      toast("已帶入房號，請輸入暱稱加入");
    }
  }
})();
