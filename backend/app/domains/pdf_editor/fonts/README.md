# PDF editor fonts

Display fonts for the PDF editor's text tools, downloaded from Google Fonts as static
TTFs. All are licensed under the SIL Open Font License 1.1
(https://openfontlicense.org), which allows bundling, subsetting and embedding them in
PDFs.

| File | Family |
| --- | --- |
| Anton.ttf | Anton |
| ArchivoBlack.ttf | Archivo Black |
| BarlowCondensed-ExtraBold.ttf | Barlow Condensed ExtraBold |
| BebasNeue.ttf | Bebas Neue |
| Montserrat-ExtraBold.ttf | Montserrat ExtraBold |
| NotoSansKR-Black.ttf | Noto Sans KR Black (cut down, see below) |
| NotoSansKR-Bold.ttf | Noto Sans KR Bold (cut down, see below) |
| Oswald-Bold.ttf | Oswald Bold |
| RobotoCondensed-Black.ttf | Roboto Condensed Black |
| SairaSemiCondensed-ExtraBold.ttf | Saira Semi Condensed ExtraBold |
| Teko-Bold.ttf | Teko Bold |
| Teko-SemiBold.ttf | Teko SemiBold |

The Latin fonts are also in `frontend/public/fonts/pdf-editor/`; keep both copies
identical, since the editor's preview and the saved PDF must use the same glyphs.

The two Noto Sans KR files are kept only here (the editor downloads them from
`GET /api/pdf-editor/fonts/{id}` when someone types Korean). They were cut down from
the 6 MB Google Fonts files to all 11,172 Hangul syllables, Hangul Jamo, Latin,
Latin-1 and common punctuation and symbols (no Hanja), with:

    pyftsubset NotoSansKR-Black.ttf --layout-features='*' --no-hinting \
      --unicodes="U+0020-007E,U+00A0-00FF,U+2010-2027,U+2030-205E,U+20A9,U+20AC,U+2116,U+2122,U+2190-2193,U+25A0-25FF,U+2600-26FF,U+3000-303F,U+3131-318E,U+1100-11FF,U+AC00-D7A3,U+FF01-FF5E"
