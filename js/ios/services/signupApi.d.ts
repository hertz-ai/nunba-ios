// Types for signupApi.js (iOS-only JS; see its header).
export function registerStudent(args: {name: string; email?: string; phone?: string}): Promise<any>;
export function verifyOtp(args: {identifier: string; otp: string}): Promise<any>;
export function isVerifySuccess(otpResponse: any): boolean;
export function isCompleteSession(token: unknown, userId: unknown): boolean;
export function sendLoginOtp(identifier: string): Promise<any>;
export function failureText(error: unknown, what: string): string;
export function needsSecondCheck(otpResponse: any): boolean;
