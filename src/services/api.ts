import { Platform } from 'react-native';
import Constants from 'expo-constants';
import * as Device from 'expo-device';
import { readSettings } from './local-settings';
import { readAuthToken } from './auth-storage';
import type { AppState, Meal, NutritionGoals, UserProfile } from '../types';
import type { NutritionProfileInput } from '../utils/nutrition';
import { localDayBounds } from '../utils/time';
import { recentMealsSince, type ServerDailyTotals } from '../utils/history';
import { toHeaderValue } from '../utils/header';
import type { ReportData } from '../utils/report';

const fallbackHost = Platform.OS === 'android' ? '10.0.2.2' : 'localhost';
const configuredUrl = process.env.EXPO_PUBLIC_API_URL?.trim();
const expoHost = Constants.expoConfig?.hostUri;
const hostUri = Platform.OS === 'web' && typeof window !== 'undefined'
  ? window.location.hostname : expoHost;
let host = fallbackHost;
if (hostUri) {
  try { host = new URL(`http://${hostUri}`).hostname; } catch { /* Keep the emulator fallback. */ }
}
const apiPort = process.env.EXPO_PUBLIC_API_PORT || '3333';
const API_URL = (configuredUrl && configuredUrl !== 'auto' ? configuredUrl : `http://${host}:${apiPort}`).replace(/\/$/, '');
export const getApiUrl = async () => (await readSettings()).apiUrl || API_URL;

export interface DatabaseDiagnostics {
  api: 'connected';
  database: 'connected' | 'unavailable';
  databaseName: string | null;
  checkedAt: string;
  latencyMs: number;
  counts: { meals: number; items: number; waterEntries: number } | null;
}

export class ApiError extends Error {
  constructor(message: string, public status: number, public body: { error?: string; code?: string; total?: number } | null) {
    super(message);
    this.name = 'ApiError';
  }
}

// Nome legível do aparelho, exibido em "Aparelhos conectados".
const clientDevice = (() => {
  const app = `CaloriQ ${Constants.expoConfig?.version ?? ''}`.trim();
  if (Platform.OS === 'web') return toHeaderValue(`${app} - Navegador`);
  const model = [Device.manufacturer, Device.modelName].filter(Boolean).join(' ');
  // Alguns Android devolvem a impressão digital do sistema em osName.
  const os = `${Platform.OS === 'ios' ? 'iOS' : 'Android'} ${Device.osVersion ?? ''}`.trim();
  return toHeaderValue([model || 'Aparelho', os, app].join(' - '));
})();

const publicAuthActions: Record<string, string | undefined> = {
  '/api/auth/login': 'entrar com e-mail',
  '/api/auth/register': 'criar a conta',
  '/api/auth/google': 'entrar com Google',
  '/api/auth/password/forgot': 'solicitar a recuperação de senha',
  '/api/auth/password/reset': 'redefinir a senha',
};

const request = async <T>(path: string, init?: RequestInit): Promise<T> => {
  const publicAuthAction = publicAuthActions[path];
  const token = publicAuthAction ? null : await readAuthToken();
  let response: Response;
  try {
    response = await fetch(`${await getApiUrl()}${path}`, {
      ...init,
      headers: { 'Content-Type': 'application/json', 'X-Client-Device': clientDevice, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...init?.headers },
    });
  } catch {
    // Sem resposta (sem internet ou servidor fora do ar): "Failed to fetch" não diz nada ao usuário.
    throw new ApiError('Não foi possível conectar ao servidor. Verifique sua internet e tente novamente.', 0, null);
  }
  if (!response.ok) {
    const body = await response.json().catch(() => null) as ApiError['body'];
    if (publicAuthAction && (response.status === 404 ||
        (response.status === 401 && body?.error === 'Faça login para continuar.'))) {
      throw new ApiError(`A API configurada não reconheceu a rota para ${publicAuthAction}. Confira o endereço e a versão do servidor.`, response.status, body);
    }
    const fallback = response.status >= 500
      ? 'O servidor está indisponível no momento. Tente novamente em alguns minutos.'
      : `O servidor respondeu com status ${response.status}.`;
    throw new ApiError(body?.error || fallback, response.status, body);
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
};

export const caloriqApi = {
  register: (data: { name: string; email: string; password: string }) => request<AuthResponse>('/api/auth/register', { method: 'POST', body: JSON.stringify(data) }),
  login: (email: string, password: string) => request<AuthResponse>('/api/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) }),
  loginWithGoogle: (idToken: string, linkPassword?: string) => request<AuthResponse>('/api/auth/google', { method: 'POST', body: JSON.stringify({ idToken, linkPassword }) }),
  getAccountSecurity: () => request<{ hasPassword: boolean; googleLinked: boolean }>('/api/account/security'),
  requestPasswordReset: (email: string) => request<{ message: string }>('/api/auth/password/forgot', { method: 'POST', body: JSON.stringify({ email }) }),
  resetPassword: (email: string, code: string, password: string) => request<AuthResponse>('/api/auth/password/reset', { method: 'POST', body: JSON.stringify({ email, code, password }) }),
  getCurrentUser: () => request<{ user: AuthUser }>('/api/auth/me'),
  logout: () => request<void>('/api/auth/logout', { method: 'POST' }),
  completeOnboarding: (profile: NutritionProfileInput) => request<OnboardingResponse>('/api/onboarding', { method: 'PUT', body: JSON.stringify(profile) }),
  getDatabaseDiagnostics: (signal: AbortSignal) => request<DatabaseDiagnostics>('/api/diagnostics/database', { signal, cache: 'no-store' }),
  getState: () => {
    const { dayStart, dayEnd } = localDayBounds();
    const mealsSince = recentMealsSince().toISOString();
    return request<AppState>(`/api/state?dayStart=${encodeURIComponent(dayStart)}&dayEnd=${encodeURIComponent(dayEnd)}&mealsSince=${encodeURIComponent(mealsSince)}`);
  },
  getDailyTotals: (from: string, to: string, timeZone: string) => request<{ days: ServerDailyTotals[] }>(
    `/api/meals/daily-totals?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&tz=${encodeURIComponent(timeZone)}`,
  ),
  updateProfile: (profile: ProfileUpdateInput) => request<ProfileUpdateResponse>('/api/profile', { method: 'PUT', body: JSON.stringify(profile) }),
  updateGoals: (goals: Partial<NutritionGoals>) => request('/api/goals', { method: 'PUT', body: JSON.stringify(goals) }),
  createMeal: (meal: Meal) => request('/api/meals', { method: 'POST', body: JSON.stringify(meal) }),
  updateMeal: (meal: Meal) => request(`/api/meals/${encodeURIComponent(meal.id)}`, { method: 'PUT', body: JSON.stringify(meal) }),
  deleteMeal: (mealId: string) => request(`/api/meals/${encodeURIComponent(mealId)}`, { method: 'DELETE' }),
  getReport: (from: string, to: string, timeZone: string) => request<ReportData>(
    `/api/reports?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&tz=${encodeURIComponent(timeZone)}`,
  ),
  listPhotos: () => request<{ photos: CloudPhoto[] }>('/api/photos'),
  uploadPhoto: (data: { imageBase64: string; angle: CloudPhoto['angle']; weight?: number; takenAt?: string }) => request<{ photo: CloudPhoto }>('/api/photos', { method: 'POST', body: JSON.stringify(data) }),
  deletePhoto: (id: string) => request<void>(`/api/photos/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  getSessions: () => request<{ sessions: AccountSession[] }>('/api/account/sessions'),
  endSession: (id: string) => request<void>(`/api/account/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  endOtherSessions: () => request<{ ended: number }>('/api/account/sessions/others', { method: 'DELETE' }),
  changePassword: (currentPassword: string, newPassword: string) => request<{ endedSessions: number }>('/api/account/password', { method: 'PUT', body: JSON.stringify({ currentPassword, newPassword }) }),
  exportAccountData: () => request<Record<string, unknown>>('/api/account/export'),
  deleteAccount: (password: string) => request<void>('/api/account', { method: 'DELETE', body: JSON.stringify({ password, confirm: 'EXCLUIR' }) }),
  addWater: (amount: number) => request<{ amount: number; total: number }>('/api/water', { method: 'POST', body: JSON.stringify({ amount, ...localDayBounds() }) }),
};

export interface CloudPhoto { id: string; url: string; angle: 'front' | 'side' | 'back'; weight?: number; createdAt: string }
export interface AccountSession { id: string; device: string; createdAt: string; lastSeenAt: string; current: boolean }
export interface AuthUser { id: string; name: string; email: string; onboardingCompleted: boolean }
export interface AuthResponse { token: string; user: AuthUser }
export interface OnboardingResponse {
  user: AuthUser;
  profile: NutritionProfileInput & { bmr: number; dailyExpenditure: number };
  goals: NutritionGoals;
}
export type ProfileUpdateInput = Omit<Partial<UserProfile>, 'avatarUrl'> & { avatarUrl?: string | null; recalculateGoals?: boolean };
export interface ProfileUpdateResponse { profile: UserProfile; goals?: NutritionGoals }
