// MAP-PLACE-BOOK-BY-DISTRICT — converts data.go.kr 15083033 shop CSV(s) into compressed district files and a dated manifest.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

export interface PlaceBookShop {
  readonly name: string;
  readonly branch: string;
  readonly category: string;
  readonly roadAddress: string;
  readonly building: string;
  readonly neighbourhood: string;
  readonly lat: number;
  readonly lon: number;
}

export interface PlaceBookDistrictFile {
  readonly code: string;
  readonly name: string;
  readonly sido: string;
  readonly shops: readonly PlaceBookShop[];
  readonly buildings?: readonly PlaceBookShop[];
}

export interface PlaceBookDistrictEntry {
  readonly code: string;
  readonly name: string;
  readonly sido: string;
  readonly aliases?: readonly string[];
  readonly formerCodes?: readonly string[];
  readonly file: string;
  readonly size: number;
  readonly sha256: string;
  readonly count: number;
}

export interface PlaceBookManifest {
  readonly version: 1;
  readonly datasetId: string;
  readonly date: string;
  readonly districtCount: number;
  readonly totalShops: number;
  readonly districts: readonly PlaceBookDistrictEntry[];
}

export interface MakePlaceBookOptions {
  readonly date?: string;
  readonly datasetId?: string;
  readonly districtExt?: string;
}

function parseCsvRows(rawText: string): string[][] {
  const text = rawText.charCodeAt(0) === 0xfeff ? rawText.slice(1) : rawText;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      if (row.length > 1 || (row.length === 1 && row[0]!.trim() !== '')) rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    if (row.length > 1 || (row.length === 1 && row[0]!.trim() !== '')) rows.push(row);
  }
  return rows;
}

function colIndex(headers: readonly string[], candidates: readonly string[]): number {
  for (const candidate of candidates) {
    const idx = headers.findIndex((h) => h.trim() === candidate);
    if (idx !== -1) return idx;
  }
  return -1;
}

function splitList(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw.split(/[|;]/).map((s) => s.trim()).filter(Boolean);
}

/** Convert CSV text(s) from data.go.kr 15083033 into compressed district files and a manifest in outDir. */
export function makePlaceBookFromCsv(
  csvInputs: string | readonly string[],
  outDir: string,
  opts: MakePlaceBookOptions = {},
): PlaceBookManifest {
  const inputs = Array.isArray(csvInputs) ? csvInputs : [csvInputs];
  const ext = opts.districtExt ?? '.json.gz';
  const date = opts.date ?? '2026-10-30';
  const datasetId = opts.datasetId ?? '15083033';

  interface DistrictAcc {
    code: string;
    name: string;
    sido: string;
    aliases: Set<string>;
    formerCodes: Set<string>;
    shops: PlaceBookShop[];
    buildings: PlaceBookShop[];
  }
  const byDistrict = new Map<string, DistrictAcc>();

  for (const csvText of inputs) {
    const rows = parseCsvRows(csvText);
    if (rows.length < 2) continue;
    const headers = rows[0]!;
    const iName = colIndex(headers, ['상호명', 'name']);
    const iBranch = colIndex(headers, ['지점명', 'branch']);
    const iCategory = colIndex(headers, ['상권업종소분류명', '상권업종중분류명', '상권업종대분류명', 'category']);
    const iRoadAddress = colIndex(headers, ['도로명주소', 'roadAddress', 'road_address']);
    const iBuilding = colIndex(headers, ['건물명', 'building']);
    const iNeighbourhood = colIndex(headers, ['법정동명', '행정동명', 'neighbourhood', 'neighborhood']);
    const iCode = colIndex(headers, ['시군구코드', 'districtCode', 'district_code']);
    const iDistrictName = colIndex(headers, ['시군구명', 'districtName', 'district_name']);
    const iSido = colIndex(headers, ['시도명', 'sido', 'province']);
    const iAliases = colIndex(headers, ['이전시군구명', 'aliases']);
    const iFormerCodes = colIndex(headers, ['이전시군구코드', 'formerCodes']);
    const iLon = colIndex(headers, ['경도', 'lon', 'lng']);
    const iLat = colIndex(headers, ['위도', 'lat']);

    const isBuildingFile = iName === -1 && colIndex(headers, ['entrance']) !== -1;
    const iEntrance = colIndex(headers, ['entrance']);
    if ((!isBuildingFile && iName === -1) || iRoadAddress === -1 || iCode === -1 || iLon === -1 || iLat === -1) {
      throw new Error('make-place-book: CSV is missing required columns (상호명, 도로명주소, 시군구코드, 경도, 위도)');
    }

    for (let r = 1; r < rows.length; r++) {
      const cols = rows[r]!;
      const code = (cols[iCode] ?? '').trim();
      const name = (cols[iName] ?? '').trim();
      const roadAddress = (cols[iRoadAddress] ?? '').trim();
      const lonText = (cols[iLon] ?? '').trim();
      const latText = (cols[iLat] ?? '').trim();
      const lon = Number(lonText);
      const lat = Number(latText);
      if (!code || (!isBuildingFile && !name) || !roadAddress || !lonText || !latText || !Number.isFinite(lon) || !Number.isFinite(lat)) continue;
      if (isBuildingFile && (cols[iEntrance] ?? '').trim() !== 'main') continue;

      const districtName = iDistrictName !== -1 ? (cols[iDistrictName] ?? '').trim() : '';
      const sido = iSido !== -1 ? (cols[iSido] ?? '').trim() : '';
      let acc = byDistrict.get(code);
      if (!acc) {
        acc = { code, name: districtName, sido, aliases: new Set(), formerCodes: new Set(), shops: [], buildings: [] };
        byDistrict.set(code, acc);
      }
      if (!acc.name && districtName) acc.name = districtName;
      if (!acc.sido && sido) acc.sido = sido;
      if (iAliases !== -1) for (const a of splitList(cols[iAliases])) acc.aliases.add(a);
      if (iFormerCodes !== -1) for (const fc of splitList(cols[iFormerCodes])) acc.formerCodes.add(fc);

      (isBuildingFile ? acc.buildings : acc.shops).push({
        name: isBuildingFile ? (iBuilding !== -1 ? (cols[iBuilding] ?? '').trim() : '') : name,
        branch: iBranch !== -1 ? (cols[iBranch] ?? '').trim() : '',
        category: iCategory !== -1 ? (cols[iCategory] ?? '').trim() : '',
        roadAddress,
        building: iBuilding !== -1 ? (cols[iBuilding] ?? '').trim() : '',
        neighbourhood: iNeighbourhood !== -1 ? (cols[iNeighbourhood] ?? '').trim() : '',
        lat,
        lon,
      });
    }
  }

  mkdirSync(outDir, { recursive: true });
  const stageDir = join(outDir, `.stage-${process.pid}-${crypto.randomUUID()}`);
  mkdirSync(stageDir, { recursive: true });

  const entries: PlaceBookDistrictEntry[] = [];
  let totalShops = 0;

  try {
    const sortedCodes = [...byDistrict.keys()].sort();
    for (const code of sortedCodes) {
      const acc = byDistrict.get(code)!;
      const file = `${code}${ext}`;
      const payload: PlaceBookDistrictFile = {
        code: acc.code,
        name: acc.name,
        sido: acc.sido,
        shops: acc.shops,
        ...(acc.buildings.length ? { buildings: acc.buildings } : {}),
      };
      const compressed = gzipSync(Buffer.from(JSON.stringify(payload), 'utf8'));
      const sha256 = createHash('sha256').update(compressed).digest('hex');
      writeFileSync(join(stageDir, file), compressed);
      entries.push({
        code: acc.code,
        name: acc.name,
        sido: acc.sido,
        ...(acc.aliases.size > 0 ? { aliases: [...acc.aliases].sort() } : {}),
        ...(acc.formerCodes.size > 0 ? { formerCodes: [...acc.formerCodes].sort() } : {}),
        file,
        size: compressed.byteLength,
        sha256,
        count: acc.shops.length,
      });
      totalShops += acc.shops.length;
    }

    const manifest: PlaceBookManifest = {
      version: 1,
      datasetId,
      date,
      districtCount: entries.length,
      totalShops,
      districts: entries,
    };
    const manifestTmp = join(stageDir, 'manifest.json');
    writeFileSync(manifestTmp, JSON.stringify(manifest, null, 2));

    for (const entry of entries) {
      renameSync(join(stageDir, entry.file), join(outDir, entry.file));
    }
    renameSync(manifestTmp, join(outDir, 'manifest.json'));
    return manifest;
  } finally {
    if (existsSync(stageDir)) rmSync(stageDir, { recursive: true, force: true });
  }
}

/** Convert CSV file(s) on disk into district files and manifest in outDir. */
export function makePlaceBook(
  csvPaths: string | readonly string[],
  outDir: string,
  opts: MakePlaceBookOptions = {},
): PlaceBookManifest {
  const paths = Array.isArray(csvPaths) ? csvPaths : [csvPaths];
  const texts = paths.map((p) => readFileSync(resolve(p), 'utf8'));
  return makePlaceBookFromCsv(texts, resolve(outDir), opts);
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const outIdx = args.indexOf('--out');
  const dateIdx = args.indexOf('--date');
  const outDir = outIdx !== -1 ? args[outIdx + 1] : undefined;
  const date = dateIdx !== -1 ? args[dateIdx + 1] : undefined;
  const inputs = args.filter((a, idx) =>
    a !== '--out' && a !== '--date' && idx !== outIdx + 1 && idx !== dateIdx + 1,
  );
  if (!outDir || inputs.length === 0) {
    console.error('Usage: bun scripts/places/make-place-book.ts <csv...> --out <dir> [--date YYYY-MM-DD]');
    process.exit(1);
  }
  const manifest = makePlaceBook(inputs, outDir, { date });
  console.log(JSON.stringify({ ok: true, date: manifest.date, districtCount: manifest.districtCount, totalShops: manifest.totalShops }));
}
