const BASE_URL = (import.meta.env.VITE_API_BASE_URL ?? "/api/v1").replace(/\/$/, "");

export type User = {
  id: string;
  name: string;
  email: string | null;
  username: string | null;
  emailVerified: boolean;
  role: string;
};

export type Tokens = {
  accessToken: string;
  refreshToken: string;
  tokenType: "Bearer";
  accessTokenExpiresIn: number;
  refreshTokenExpiresAt: string;
};

export type StartResult = { challenge_id: string; expires_in: number };

export type VerifyResult =
  | { status: "authenticated"; user: User; tokens: Tokens }
  | { status: "new_account"; ticket: string };

export type CompleteResult = { user: User; tokens: Tokens };

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

type ErrorBody = {
  error?: { code?: string; details?: Array<{ path: string | null; message: string }> };
};

/** The API answers with an error code, not prose, so the words live here. */
function describe(status: number, body: ErrorBody | null): ApiError {
  const code = body?.error?.code;
  const detail = body?.error?.details?.[0]?.message;

  if (detail) return new ApiError(detail, status, code);
  switch (code) {
    case "CONFLICT":
      return new ApiError("That username is already taken.", status, code);
    case "UNAUTHORIZED":
      return new ApiError("That code is invalid or has expired.", status, code);
    case "TOO_MANY_REQUESTS":
      return new ApiError("Too many attempts. Wait a minute and try again.", status, code);
    case "VALIDATION_ERROR":
      return new ApiError("That doesn't look right. Check it and try again.", status, code);
    default:
      return new ApiError("Something went wrong. Please try again.", status, code);
  }
}

async function post<T>(path: string, body: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${BASE_URL}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    throw new ApiError(
      "Can't reach LynkChat right now. Check your connection and try again.",
      0,
    );
  }

  const text = await response.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }

  if (!response.ok) {
    throw describe(response.status, parsed as ErrorBody | null);
  }
  return parsed as T;
}

export function startSignIn(identifier: string, type: "phone" | "email") {
  return post<StartResult>("/auth/start", { identifier, type });
}

export function verifyCode(challengeId: string, code: string) {
  return post<VerifyResult>("/auth/verify", { challenge_id: challengeId, code });
}

export function completeSignUp(ticket: string, username: string) {
  return post<CompleteResult>("/auth/complete", { ticket, username });
}

export async function signOut(refreshToken: string): Promise<void> {
  try {
    await post("/auth/logout", { refreshToken });
  } catch {
    // Signing out locally should never depend on the network.
  }
}
