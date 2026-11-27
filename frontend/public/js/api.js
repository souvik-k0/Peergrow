// The cPanel deployment may be mounted at /peergrow while local development
// is served from /. Infer the mount prefix from the first URL segment.
const knownRootSegments = new Set([
    'admin', 'ind-member', 'independent', 'js', 'css', 'images', 'uploads',
    'member', 'submember', 'api', 'login', 'login.html', 'register', 'register.html',
    'profile', 'profile.html', 'index', 'index.html'
]);
const firstPathSegment = window.location.pathname.split('/').filter(Boolean)[0] || '';
window.PEER_APP_BASE_PATH = firstPathSegment && !knownRootSegments.has(firstPathSegment) ? `/${firstPathSegment}` : '';
const API_BASE_URL = `${window.PEER_APP_BASE_PATH}/api`;

window.appUrl = function appUrl(path) {
    const cleanPath = String(path || '');
    if (!cleanPath.startsWith('/')) return cleanPath;
    if (window.PEER_APP_BASE_PATH && cleanPath.startsWith(`${window.PEER_APP_BASE_PATH}/`)) return cleanPath;
    return `${window.PEER_APP_BASE_PATH}${cleanPath}`;
};

window.escapeHtml = function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
};

window.safeToken = function safeToken(value, fallback = '') {
    const cleaned = String(value ?? '').replace(/[^a-zA-Z0-9_-]/g, '');
    return cleaned || fallback;
};

function rewriteAppLinks() {
    if (!window.PEER_APP_BASE_PATH) return;
    document.querySelectorAll('a[href^="/"]').forEach(anchor => {
        const href = anchor.getAttribute('href');
        if (!href || href.startsWith('//')) return;
        anchor.setAttribute('href', window.appUrl(href));
    });
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', rewriteAppLinks);
} else {
    rewriteAppLinks();
}

const api = {
    async request(endpoint, options = {}) {
        const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
        const token = localStorage.getItem('access_token');
        if (token) headers.Authorization = `Bearer ${token}`;
        try {
            const response = await fetch(`${API_BASE_URL}${endpoint}`, { ...options, headers });
            const data = await response.json().catch(() => ({}));
            if (response.status === 401 && !endpoint.startsWith('/auth/login') && !endpoint.startsWith('/auth/register')) {
                localStorage.removeItem('access_token');
                localStorage.removeItem('user');
                if (!window.location.pathname.includes('login')) window.location.href = window.appUrl('/login.html');
            }
            if (!response.ok) return { error: data.error || 'Request failed' };
            return data;
        } catch (error) {
            console.error('[API] Network error on', endpoint, error.message);
            return { error: 'Network error. Please check your connection.' };
        }
    },
    get(endpoint) { return this.request(endpoint, { method: 'GET' }); },
    post(endpoint, body) { return this.request(endpoint, { method: 'POST', body: JSON.stringify(body) }); },
    put(endpoint, body) { return this.request(endpoint, { method: 'PUT', body: JSON.stringify(body) }); },
    delete(endpoint) { return this.request(endpoint, { method: 'DELETE' }); },
    async loadProtectedMedia(relativeUrl, imgElement, linkElement = null) {
        if (!relativeUrl || !imgElement) return;
        const token = localStorage.getItem('access_token');
        try {
            const response = await fetch(window.appUrl(relativeUrl), {
                headers: token ? { Authorization: `Bearer ${token}` } : {}
            });
            if (!response.ok) throw new Error('Failed to load protected image');
            const blob = await response.blob();
            const objectUrl = URL.createObjectURL(blob);
            if (imgElement.dataset.objectUrl) {
                URL.revokeObjectURL(imgElement.dataset.objectUrl);
            }
            imgElement.dataset.objectUrl = objectUrl;
            imgElement.src = objectUrl;
            if (linkElement) linkElement.href = objectUrl;
        } catch (error) {
            if (typeof imgElement.onerror === 'function') imgElement.onerror();
        }
    }
};
