/** Service setup metadata shared by the CLI, runtime key loader, and manual. */
export interface ServiceKeyCatalogEntry {
  id: string;
  label: string;
  kind: 'api-key' | 'subscription' | 'oauth' | 'cli' | 'local';
  envNames: readonly string[];
  /** Secret-store IDs read by the runtime consumer for this service. */
  storeIds?: readonly string[];
  /** Prefix hints used to recognise a pasted key. Longest match wins. */
  keyPrefixes?: readonly string[];
  /** Whether an app-scoped credential reference may target this service. */
  appAttachable?: boolean;
  setupUrl: string;
  usedBy: string;
  cost: 'account-plan' | 'usage-based' | 'plan-dependent' | 'local';
  verification: string;
  demoRequired: boolean;
}

export const SERVICE_KEY_CATALOG: readonly ServiceKeyCatalogEntry[] = [
  { id: 'codex', label: 'OpenAI Codex', kind: 'subscription', envNames: [], setupUrl: 'https://platform.openai.com/docs/codex/auth', usedBy: '씬 1 리서치 · 사이드탭 미션', cost: 'account-plan', verification: 'elanous auth status', demoRequired: true },
  { id: 'claude-code', label: 'Claude Code', kind: 'subscription', envNames: [], setupUrl: 'https://docs.anthropic.com/en/docs/claude-code/overview', usedBy: '씬 1 비교 · 사이드탭 미션', cost: 'account-plan', verification: 'claude auth status', demoRequired: true },
  { id: 'exa', label: 'Exa', kind: 'api-key', envNames: ['EXA_API_KEY'], setupUrl: 'https://dashboard.exa.ai/api-keys', usedBy: '씬 1 리서치 · 씬 2 흡수', cost: 'usage-based', verification: 'POST /search · 상태 코드만', demoRequired: true },
  { id: 'firecrawl', label: 'Firecrawl', kind: 'api-key', envNames: ['FIRECRAWL_API_KEY'], storeIds: ['cred:firecrawl.api_key'], keyPrefixes: ['fc-'], setupUrl: 'https://www.firecrawl.dev/app/api-keys', usedBy: '씬 2 흡수', cost: 'usage-based', verification: 'POST /v2/scrape · 상태 코드만', demoRequired: true },
  { id: 'xai', label: 'xAI / Grok API', kind: 'api-key', envNames: ['XAI_API_KEY', 'GROK_API_KEY'], setupUrl: 'https://console.x.ai/', usedBy: '씬 2 흡수 · Grok API', cost: 'usage-based', verification: 'GET /v1/models · 상태 코드만', demoRequired: true },
  { id: 'tavily', label: 'Tavily', kind: 'api-key', envNames: ['TAVILY_API_KEY', 'TAVILY_KEY'], keyPrefixes: ['tvly-'], setupUrl: 'https://app.tavily.com/home', usedBy: '웹 검색 대체 경로', cost: 'usage-based', verification: 'POST /search · 상태 코드만', demoRequired: false },
  { id: 'openrouter', label: 'OpenRouter', kind: 'api-key', envNames: ['OPENROUTER_API_KEY'], storeIds: ['cred:openrouter.api_key'], setupUrl: 'https://openrouter.ai/keys', usedBy: 'OpenRouter 모델', cost: 'usage-based', verification: 'GET /api/v1/key · 상태 코드만', demoRequired: true },
  { id: 'timelyrouter', label: 'TimelyRouter', kind: 'api-key', envNames: ['TIMELYROUTER_API_KEY'], setupUrl: 'https://docs.elanous.ai/models/providers/', usedBy: 'TimelyRouter 계정별 OpenAI 호환 모델', cost: 'usage-based', verification: '설정된 HTTPS 주소의 GET /models · 상태 코드만 · 주소 없으면 저장 거부', demoRequired: true },
  { id: 'linear', label: 'Linear API', kind: 'api-key', envNames: ['LINEAR_API_KEY'], storeIds: ['connector.linear.apiKey'], keyPrefixes: ['lin_api_'], setupUrl: 'https://linear.app/settings/api', usedBy: '씬 2 능동 비서', cost: 'plan-dependent', verification: 'GraphQL viewer · 상태 코드만', demoRequired: true },
  { id: 'telegram', label: 'Telegram bot', kind: 'api-key', envNames: ['ELANOUS_TELEGRAM_BOT_TOKEN'], setupUrl: 'https://t.me/BotFather', usedBy: '씬 2 · 씬 3 채널', cost: 'local', verification: 'getMe · 상태 코드만', demoRequired: true },
  { id: 'telegram-chat', label: 'Telegram chat ID', kind: 'api-key', envNames: ['ELANOUS_TELEGRAM_CHAT_ID'], setupUrl: 'https://core.telegram.org/bots/features#botfather', usedBy: '데모 알림 대상', cost: 'local', verification: 'getChat · 상태 코드만 · 미발송', demoRequired: true },
  { id: 'google-workspace', label: 'Google Workspace', kind: 'oauth', envNames: [], setupUrl: 'https://developers.google.com/workspace/guides/get-started', usedBy: 'Gmail · Drive 커넥터', cost: 'account-plan', verification: '로그인 상태 확인 · 토큰 미표시', demoRequired: false },
  { id: 'aside', label: 'Aside browser', kind: 'cli', envNames: [], setupUrl: 'https://github.com/elanous-ai/aside', usedBy: '브라우저 자동화', cost: 'plan-dependent', verification: 'aside status', demoRequired: true },
  { id: 'github', label: 'GitHub CLI', kind: 'cli', envNames: [], setupUrl: 'https://cli.github.com/', usedBy: '공개 저장소 · 개발 플러그인', cost: 'local', verification: 'gh auth status', demoRequired: true },
  { id: 'video-render', label: 'Video render', kind: 'local', envNames: [], setupUrl: 'https://ffmpeg.org/download.html', usedBy: '데모 하이라이트 렌더', cost: 'local', verification: 'ffmpeg -version', demoRequired: false },
  { id: 'openai-api', label: 'OpenAI API', kind: 'api-key', envNames: ['OPENAI_API_KEY'], setupUrl: 'https://platform.openai.com/api-keys', usedBy: 'OpenAI 모델 · Codex API-key 경로', cost: 'usage-based', verification: 'GET /v1/models · 상태 코드만', demoRequired: false, appAttachable: true },
  { id: 'anthropic-api', label: 'Anthropic API', kind: 'api-key', envNames: ['ANTHROPIC_API_KEY'], setupUrl: 'https://console.anthropic.com/settings/keys', usedBy: 'Claude API', cost: 'usage-based', verification: 'GET /v1/models · 상태 코드만', demoRequired: false },
  { id: 'gemini-api', label: 'Google Gemini API', kind: 'api-key', envNames: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'], setupUrl: 'https://aistudio.google.com/app/apikey', usedBy: 'Gemini 모델', cost: 'usage-based', verification: '모델 목록 · 상태 코드만', demoRequired: false },
  { id: 'opengateway', label: 'OpenGateway', kind: 'api-key', envNames: ['OPENGATEWAY_API_KEY'], setupUrl: 'https://apis.opengateway.ai/', usedBy: 'OpenAI 호환 모델 대체 경로', cost: 'usage-based', verification: 'GET /v1/models · 상태 코드만', demoRequired: false },
  { id: 'supadata', label: 'Supadata', kind: 'api-key', envNames: ['SUPADATA_API_KEY'], setupUrl: 'https://supadata.ai/', usedBy: 'YouTube 자막', cost: 'usage-based', verification: '자막 API · 상태 코드만', demoRequired: false },
  { id: 'elevenlabs', label: 'ElevenLabs', kind: 'api-key', envNames: ['ELEVENLABS_API_KEY'], setupUrl: 'https://elevenlabs.io/app/settings/api-keys', usedBy: '음성 합성', cost: 'usage-based', verification: 'GET /v1/user · 상태 코드만', demoRequired: false, appAttachable: true },
  { id: 'higgsfield', label: 'Higgsfield', kind: 'api-key', envNames: [], storeIds: ['higgsfield.key_id', 'higgsfield.secret'], setupUrl: 'https://console.higgsfield.ai/', usedBy: '앱 미디어 생성 · 영상 생성 파이프라인', cost: 'usage-based', verification: 'Higgsfield API 인증 요청 · HTTP 상태 코드만 · 응답 본문 미기록', demoRequired: false, appAttachable: true },
  { id: 'brave-search', label: 'Brave Search', kind: 'api-key', envNames: ['BRAVE_API_KEY'], storeIds: ['cred:brave.api_key'], keyPrefixes: ['BSA'], setupUrl: 'https://brave.com/search/api/', usedBy: '웹 검색 대체 경로', cost: 'usage-based', verification: '검색 API · 상태 코드만', demoRequired: false },
  { id: 'youtube-data', label: 'YouTube Data API', kind: 'api-key', envNames: ['YOUTUBE_API_KEY'], setupUrl: 'https://console.cloud.google.com/apis/credentials', usedBy: 'YouTube 메타데이터', cost: 'usage-based', verification: 'videos.list · 상태 코드만', demoRequired: false },
  { id: 'apify', label: 'Apify', kind: 'api-key', envNames: ['APIFY_TOKEN'], keyPrefixes: ['apify_api_'], setupUrl: 'https://console.apify.com/account/integrations', usedBy: 'X 수집', cost: 'usage-based', verification: '사용자 API · 상태 코드만', demoRequired: false },
  { id: 'toss', label: 'Toss Securities Open API', kind: 'api-key', envNames: ['TOSSINVEST_CLIENT_ID', 'TOSSINVEST_CLIENT_SECRET', 'TOSSINVEST_ACCOUNT_SEQ', 'TOSSINVEST_BASE_URL'], storeIds: ['cred:toss.client_id', 'cred:toss.client_secret', 'cred:toss.account_seq', 'cred:toss.base_url'], setupUrl: 'https://developers.tossinvest.com/docs', usedBy: '한국·미국 주식 시세·일봉 읽기', cost: 'account-plan', verification: '시세 읽기 계약 · 상태 코드만', demoRequired: false },
  { id: 'eodhd', label: 'EODHD', kind: 'api-key', envNames: ['EODHD_API_KEY'], storeIds: ['cred:eodhd.api_key'], setupUrl: 'https://eodhd.com/financial-apis/', usedBy: '미국·한국 주식 시세·일봉 읽기', cost: 'usage-based', verification: '시세 읽기 계약 · 상태 코드만', demoRequired: false },
  { id: 'twelvedata', label: 'Twelve Data', kind: 'api-key', envNames: ['TWELVEDATA_API_KEY'], storeIds: ['cred:twelvedata.api_key'], setupUrl: 'https://twelvedata.com/docs', usedBy: '미국 주식 시세·분봉 읽기', cost: 'plan-dependent', verification: '시세 읽기 계약 · 상태 코드만', demoRequired: false },
  { id: 'fds', label: 'Financial Datasets', kind: 'api-key', envNames: ['FDS_API_KEY'], storeIds: ['cred:fds.api_key'], setupUrl: 'https://www.financialdatasets.ai/pricing', usedBy: '미국 주식 시세·일봉·기업 정보 읽기', cost: 'plan-dependent', verification: '시세 읽기 계약 · 상태 코드만', demoRequired: false },
  { id: 'kis', label: 'Korea Investment & Securities Open API', kind: 'api-key', envNames: ['KIS_APP_KEY', 'KIS_APP_SECRET', 'KIS_ACCOUNT'], storeIds: ['cred:kis.app_key', 'cred:kis.app_secret', 'cred:kis.account'], setupUrl: 'https://apiportal.koreainvestment.com/about-howto', usedBy: '한국 주식 시세·일봉·투자자 수급 읽기', cost: 'account-plan', verification: '시세 읽기 계약 · 상태 코드만', demoRequired: false },
  { id: 'krx', label: 'KRX Data Marketplace Open API', kind: 'api-key', envNames: ['KRX_API_KEY'], storeIds: ['cred:krx.api_key'], setupUrl: 'https://openapi.krx.co.kr/contents/OPP/INFO/OPPINFO003.jsp', usedBy: '한국 거래소 일별 시장 데이터 읽기', cost: 'account-plan', verification: '시장 데이터 읽기 계약 · 상태 코드만', demoRequired: false },
  { id: 'upstage', label: 'Upstage', kind: 'api-key', envNames: ['UPSTAGE_API_KEY'], storeIds: ['cred:upstage.api_key'], keyPrefixes: ['up_'], setupUrl: 'https://console.upstage.ai/api-keys', usedBy: '문서 파싱', cost: 'usage-based', verification: '문서 API · 상태 코드만', demoRequired: false },
] as const;

/** Services `verifyServiceKey` has no request for: their key is kept as given, and a person is told so before saving. */
export const UNCHECKED_SERVICE_IDS: ReadonlySet<string> = new Set([
  'supadata', 'elevenlabs', 'brave-search', 'youtube-data', 'apify', 'toss', 'eodhd', 'twelvedata', 'fds', 'kis', 'krx', 'upstage',
]);

export function renderServiceKeyCatalogMarkdown(): string {
  const rows = SERVICE_KEY_CATALOG.map(item => `| ${item.id} | ${item.label} | ${item.kind} | ${[...item.envNames, ...(item.storeIds ?? [])].join(', ') || '로그인/설치'} | ${item.setupUrl} | ${item.cost} | ${item.usedBy} | ${item.verification} | ${item.demoRequired ? '씬 사용' : '선택'} |`);
  return ['| id | 서비스 | 인증 | 환경 변수 / 저장소 ID | 설정 위치 | 비용 유형 | 사용처 | 최소 확인 | 판정 |', '|---|---|---|---|---|---|---|---|---|', ...rows].join('\n');
}
