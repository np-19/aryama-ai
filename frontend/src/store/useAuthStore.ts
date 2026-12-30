import { create } from 'zustand';
import type { User } from '../types/api';
import { useChatStore } from './useChatStore';
import {
  clearToken,
  getStoredUser,
  getToken,
  setStoredUser,
  setToken
} from '../lib/api';

export type AuthStatus = 'checking' | 'guest' | 'authenticated';

export interface AuthState {
  token: string | null;
  user: User | null;
  status: AuthStatus;
  setSession: (payload: { token: string; user: User | null }) => void;
  setUser: (user: User | null) => void;
  setStatus: (status: AuthStatus) => void;
  logout: () => void;
}

const initialToken = getToken();

export const useAuthStore = create<AuthState>((set) => ({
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
  window.addEventListener('bench:token_refreshed', (event: Event) => {
    const detail = (event as CustomEvent<{ token?: string; user?: User | null }>).detail || {};
    const { token, user } = detail;
    if (token) {
      useAuthStore.getState().setSession({
        token,
        user: user || useAuthStore.getState().user
      });
    }
  });
}
