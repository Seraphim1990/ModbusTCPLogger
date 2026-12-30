// One owner for a view subscription, including reconnects and all socket timers.
let viewSocketSession = null;

function viewSessionActive(session) {
    return viewSocketSession === session && state.currentMode === session.mode
        && (session.mode === 'telemetry' ? isAdmin() : state.currentGroupId === session.groupId);
}

function closeViewSocket(session) {
    clearTimeout(session.connectTimer);
    clearTimeout(session.pongTimer);
    clearInterval(session.heartbeatTimer);
    session.connectTimer = session.pongTimer = session.heartbeatTimer = null;
    if (viewSocketSession === session) session.onRetry?.();
    const socket = state.ws;
    state.ws = null;
    if (socket) {
        socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null;
        socket.close();
    }
}

function disconnectViewWebSocket() {
    const session = viewSocketSession;
    viewSocketSession = null;
    if (session) {
        clearTimeout(session.retryTimer);
        closeViewSocket(session);
    }
}

function viewTokenExpiresSoon() {
    try {
        const payload = auth.getAccess().split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
        const claims = JSON.parse(atob(payload));
        return !Number.isFinite(claims.exp) || claims.exp * 1000 <= Date.now() + 60000;
    } catch {
        return true;
    }
}

function scheduleViewReconnect(session) {
    if (!viewSessionActive(session) || session.retryTimer !== null) return;
    const delay = Math.min(1000 * (2 ** Math.min(session.retries++, 5)), 30000);
    session.retryTimer = setTimeout(() => {
        session.retryTimer = null;
        openViewSocket(session);
    }, delay);
}

function retryViewSocket(session, socket) {
    if (!viewSessionActive(session) || state.ws !== socket) return;
    closeViewSocket(session);
    session.refreshRequired = true;
    scheduleViewReconnect(session);
}

function pingViewSocket(session, socket) {
    if (!viewSessionActive(session) || state.ws !== socket
        || socket.readyState !== WebSocket.OPEN || session.pongTimer !== null) return;
    try {
        socket.send('ping');
        session.pongTimer = setTimeout(() => retryViewSocket(session, socket), 10000);
    } catch {
        retryViewSocket(session, socket);
    }
}

async function openViewSocket(session) {
    if (!viewSessionActive(session) || session.connecting || state.ws) return;
    session.connecting = true;
    try {
        if (viewTokenExpiresSoon() || (session.refreshRequired && auth.getRefresh())) {
            const refreshed = await tryRefresh();
            if (!viewSessionActive(session)) return;
            if (!refreshed) {
                if (!auth.getRefresh()) goToLogin();
                else scheduleViewReconnect(session);
                return;
            }
        }
        if (!viewSessionActive(session)) return;
        session.refreshRequired = false;
        const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
        const token = encodeURIComponent(auth.getAccess() || '');
        const socket = new WebSocket(`${protocol}//${location.host}/live_data?token=${token}`);
        state.ws = socket;
        session.connectTimer = setTimeout(() => retryViewSocket(session, socket), 15000);
        socket.onopen = () => {
            if (!viewSessionActive(session) || state.ws !== socket) return;
            clearTimeout(session.connectTimer);
            session.connectTimer = null;
            session.retries = 0;
            try {
                socket.send(JSON.stringify(session.subscription));
            } catch {
                retryViewSocket(session, socket);
                return;
            }
            session.heartbeatTimer = setInterval(() => pingViewSocket(session, socket), 20000);
        };
        socket.onmessage = (event) => {
            if (!viewSessionActive(session) || state.ws !== socket) return;
            if (event.data === 'pong') {
                clearTimeout(session.pongTimer);
                session.pongTimer = null;
                return;
            }
            try {
                const data = JSON.parse(event.data);
                if (session.onData) {
                    session.onData(data);
                    return;
                }
                if (data.values) handleValueEvents(data.values);
                if (data.nodes) handleNodeEvents(data.nodes);
                if (data.devices) handleDeviceEvents(data.devices);
            } catch (error) {
                console.warn('Invalid live-data message', error);
            }
        };
        // All close codes reconnect; intentional shutdown detaches these handlers first.
        socket.onclose = socket.onerror = () => retryViewSocket(session, socket);
    } catch {
        if (viewSessionActive(session)) {
            closeViewSocket(session);
            scheduleViewReconnect(session);
        }
    } finally {
        session.connecting = false;
    }
}

function connectViewWebSocket(subGroups) {
    const tags = subGroups.flatMap(sg => sg.values).map(value => value.value_tag);
    const nodes = viewData?.nodes || [];
    const devices = viewData?.devices || [];
    startLiveSubscription('view', { values: tags, nodes, devices });
}

function startLiveSubscription(mode, subscription, onData, onRetry) {
    disconnectViewWebSocket();
    if (!Object.values(subscription).some(items => items.length)) return;
    const session = {
        groupId: state.currentGroupId,
        mode, subscription, onData, onRetry,
        retries: 0, connecting: false, refreshRequired: false,
        retryTimer: null, connectTimer: null, pongTimer: null, heartbeatTimer: null,
    };
    viewSocketSession = session;
    openViewSocket(session);
}

function resumeViewWebSocket() {
    const session = viewSocketSession;
    if (!session || !viewSessionActive(session)) return;
    if (state.ws?.readyState === WebSocket.OPEN && !viewTokenExpiresSoon()) {
        pingViewSocket(session, state.ws);
    } else if (!session.connecting) {
        closeViewSocket(session);
        clearTimeout(session.retryTimer);
        session.retryTimer = null;
        openViewSocket(session);
    }
}
window.addEventListener('online', resumeViewWebSocket);
document.addEventListener('visibilitychange', () => {
    if (!document.hidden) resumeViewWebSocket();
});
