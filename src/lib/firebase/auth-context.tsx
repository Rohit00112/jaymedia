'use client';

import React, { createContext, useContext, useEffect, useState } from 'react';
import {
  onAuthStateChanged,
  signInWithCustomToken,
  signInWithEmailAndPassword,
  signOut as firebaseSignOut,
  type User,
} from 'firebase/auth';
import { getFirebaseAuth } from './client';

interface AuthContextType {
  user: User | null;
  loading: boolean;
  isAdmin: boolean;
  login: (email: string, pass: string) => Promise<void>;
  loginWithCustomToken: (customToken: string) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType>({
  user: null,
  loading: true,
  isAdmin: false,
  login: async () => {},
  loginWithCustomToken: async () => {},
  logout: async () => {},
});

function writeAdminCookie(rawToken?: string) {
  if (typeof document === 'undefined') return;
  const isHttps = typeof window !== 'undefined' && window.location.protocol === 'https:';
  const secureFlag = isHttps ? '; Secure' : '';
  if (rawToken) {
    document.cookie = `jmm_admin_token=${encodeURIComponent(rawToken)}; path=/; SameSite=Strict${secureFlag}`;
  } else {
    document.cookie = `jmm_admin_token=; path=/; max-age=0; SameSite=Strict${secureFlag}`;
  }
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [isAdmin, setIsAdmin] = useState(false);

  useEffect(() => {
    try {
      const auth = getFirebaseAuth();
      const unsubscribe = onAuthStateChanged(auth, async (currentUser) => {
        setUser(currentUser);
        if (currentUser) {
          const token = await currentUser.getIdTokenResult();
          const emailLower = (currentUser.email || '').toLowerCase();
          const isOfficialDomain =
            emailLower.endsWith('@jaymediamanagement.com') ||
            emailLower.endsWith('@jaymedia.com');
          const isScannerAccount = token.claims.role === 'scanner';
          const resolvedAdmin =
            token.claims.admin === true ||
            (!isScannerAccount && Boolean(currentUser.emailVerified) && isOfficialDomain);

          if (resolvedAdmin) {
            writeAdminCookie(token.token);
          } else {
            writeAdminCookie(undefined);
          }
          setIsAdmin(resolvedAdmin);
        } else {
          writeAdminCookie(undefined);
          setIsAdmin(false);
        }
        setLoading(false);
      });

      return () => unsubscribe();
    } catch {
      queueMicrotask(() => setLoading(false));
    }
  }, []);

  const login = async (email: string, pass: string) => {
    const auth = getFirebaseAuth();
    await signInWithEmailAndPassword(auth, email, pass);
  };

  const loginWithCustomToken = async (customToken: string) => {
    const auth = getFirebaseAuth();
    await signInWithCustomToken(auth, customToken);
  };

  const logout = async () => {
    const auth = getFirebaseAuth();
    await firebaseSignOut(auth);
    writeAdminCookie(undefined);
    setUser(null);
    setIsAdmin(false);
  };

  return (
    <AuthContext.Provider
      value={{ user, loading, isAdmin, login, loginWithCustomToken, logout }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}

