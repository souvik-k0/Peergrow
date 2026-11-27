// Local Peergrow authentication backed by the Express API and MySQL.
const auth = {
    async login(email, password) {
        const res = await api.post('/auth/login', { email, password });
        if (!res.error && res.token && res.user) {
            localStorage.setItem('access_token', res.token);
            localStorage.setItem('user', JSON.stringify(res.user));
        }
        return res;
    },

    async register(userData) {
        const res = await api.post('/auth/register', userData);
        if (!res.error && res.token && res.user) {
            localStorage.setItem('access_token', res.token);
            localStorage.setItem('user', JSON.stringify(res.user));
        }
        return res;
    },

    logout() {
        localStorage.removeItem('access_token');
        localStorage.removeItem('user');
        window.location.href = `${window.PEER_APP_BASE_PATH || ''}/login.html`;
    },

    getUser() {
        try { return JSON.parse(localStorage.getItem('user') || 'null'); }
        catch { return null; }
    },

    async refreshUser() {
        if (!this.isAuthenticated()) return null;
        const user = await api.get('/auth/me');
        if (user && !user.error) {
            localStorage.setItem('user', JSON.stringify(user));
            return user;
        }
        return this.getUser();
    },

    isAuthenticated() { return !!localStorage.getItem('access_token'); }
};
