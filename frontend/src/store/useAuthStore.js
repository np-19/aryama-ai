import { create } from 'zustand';
import { useChatStore } from './useChatStore';
import {
  clearToken,
  getStoredUser,
  getToken,
  setStoredUser,
  setToken
} from '../lib/api';

const initialToken = getToken();

export const useAuthStore = create((set) => ({
  token: initialToken,
  user: getStoredUser(),
  status: initialToken ? 'checking' : 'guest',

  setSession: ({ token, user }) => {
    setToken(token);
    setStoredUser(user);
    set({ token, user, status: 'authenticated' });
  },

  setUser: (user) => {
    setStoredUser(user);
    set({ user, status: 'authenticated' });
  },

  setStatus: (status) => set({ status }),

  logout: () => {
    const chat = useChatStore.getState();
    if (chat.selectedModel?.startsWith('connected:')) chat.setSelectedModel(null);
    clearToken();
    setStoredUser(null);
    set({ token: null, user: null, status: 'guest' });
  }
}));

if (typeof window !== 'undefined') {
  window.addEventListener('bench:token_refreshed', (event) => {
    const { token, user } = event.detail || {};
    if (token) {
      useAuthStore.getState().setSession({
        token,
        user: user || useAuthStore.getState().user
      });
    }
  });
}
