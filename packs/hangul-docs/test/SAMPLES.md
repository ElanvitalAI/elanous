# Public sample documents

The optional real-document test (`HANGUL_DOCS_LIVE=1 HANGUL_DOCS_SAMPLES_DIR=<folder> bun test packs/hangul-docs/test/hangul.test.ts`)
was run on 2026-12-04 with these public Korean government documents. They are not stored in this repository;
download them into a folder of your own.

| File (local name) | What it is | Format (by bytes) | Source |
|---|---|---|---|
| `nts-press.hwpx` | 국세청 보도참고자료 «2026 적극행정+창의학습 성과공유대회» (2026-07-03) | HWPX | mpm.go.kr 사전정보공표 게시판, cntId 35738, attachment 2 |
| `nts-press.hwp` | the same press release, HWP version | HWP 5 | same post, attachment 1 |
| `khs-press.hwpx` | 국가유산청 보도자료 «분청사기 음각선어문 편병 보물 지정» (2026-06-26) | HWPX | mpm.go.kr, cntId 35736 |
| `mcst-rfp.hwp` | 문화체육관광부 제안요청서 «2025 오디x아이파크몰 국내여행 홍보 행사 운영» (2.7 MB, 39 tables) | HWP 5 | mcst.go.kr 입찰정보 pSeq=17227, attachment 2 |
| `mcst-bid-notice.hwp` | the matching 입찰공고문 | HWP 5 | mcst.go.kr pSeq=17227, attachment 1 |
| `mcst-bid-notice.hwpx` | 국립현대미술관 입찰공고문 posted as «.hwpx» but actually binary HWP 5 (mislabelled extension) | HWP 5 | mcst.go.kr pSeq=20544, attachment 1 |

Pages: <https://www.mpm.go.kr/proactivePublicService/local/localNotice/?boardId=bbs_0000000000000192&mode=view&cntId=35738>,
<https://www.mcst.go.kr/site/s_notice/notice/bidView.jsp?pSeq=17227>, <https://www.mcst.go.kr/site/s_notice/notice/bidView.jsp?pSeq=20544>.

Observed on a remote test host (kordoc 4.25.41): every file read in 1–3 s; the HWP and HWPX versions of the 국세청 release give
identical Markdown; HWP → HWPX conversion keeps every table cell-for-cell (39/39 tables in the RFP, merged cells
included), and the converted HWPX reads back to the same Markdown as the agency's own HWPX.
