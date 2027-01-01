// 출처: #115920 — «이름만, 비밀 없음»: 흔한 토큰 꼴(접두 키·Bearer·긴 hex/base64 덩어리).
const SECRET_SHAPE = /\b(sk|pk|ghp|gho|xox[abp]|AKIA)[-_A-Za-z0-9]{12,}|\bBearer\s+\S{8,}|\b[A-Fa-f0-9]{40,}\b|\b[A-Za-z0-9+/_-]{48,}={0,2}/;

export const looksSecret = (text: string): boolean => SECRET_SHAPE.test(text);
