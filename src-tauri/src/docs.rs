//! Документы Word (.docx) во встроенном просмотрщике (этап 1 duopulse-264):
//! файл, открытый из проводника (ассоциация Windows, main.rs shell-open),
//! показывается внутренней страницей `duopulse://docs?src=<путь>` (роутер
//! src/main.ts → src/pages/docs.ts, рендер docx-preview; старый бинарный
//! формат .doc страница честно отклоняет подсказкой — ассоциацию .doc у
//! системы не отбираем, Word остаётся владельцем).
//!
//! Модуль общий для десктопа (бина main.rs: команды docs.context /
//! docs.read_chunk в bridge.rs, shell-open в main.rs) и мобильной либы
//! (mobile_docx_chunk): здесь — чистые функции и общее чтение кусками,
//! хендлеры контракта — в bridge.rs (bin), мобильные — в mobile_docx.rs.
//! Компилируется везде, тесты — на хосте.

use schemars::JsonSchema;
use serde::Serialize;
use std::io::{Read, Seek, SeekFrom};
// url::Url напрямую (не tauri::Url): модуль общий с мобильной либой, а
// tauri::Url в lib-таргете тянет в тест-бинар десктопную машинерию
// (wry/muda → comctl32 v6 без манифеста — 0xc0000139, грабля duopulse-085);
// tauri::Url — тот же тип (реэкспорт url), десктопные хендлеры передают его
// в эти функции без преобразований.
use url::Url;

/// Размер куска docs.read_chunk/mobile_docx_chunk: 512 КБ без двух байт —
/// кратен трём: промежуточные куски кодируются БЕЗ padding (склейка кусков
/// остаётся валидным base64, duopulse-260); ~700 КБ base64 на вызов IPC —
/// десятки вызовов на документ без пиков памяти.
pub const CHUNK_LEN: u64 = 512 * 1024 - 2;

/// Расширения документов, которые принимает просмотрщик: .docx (рендер
/// docx-preview), .xlsx/.xls (таблица, duopulse-359 — страница различает
/// Word/Excel по содержимому zip, «*.xls» с xlsx-начинкой открывается
/// таблицей) и .doc (страница показывает подсказку «старый формат —
/// пересохраните»; парсинга бинарных OLE нет).
fn is_doc_ext(path: &str) -> bool {
    let ext = std::path::Path::new(path)
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    matches!(ext.as_str(), "docx" | "doc" | "xlsx" | "xls")
}

/// Канонический URL вкладки-просмотрщика: `duopulse://docs?src=<encoded>`.
/// Путь кодируется по percent-правилам URL-запроса (кириллица, пробелы,
/// `\` и `:`). None — файл не документа (вызовущий остаётся на file://).
pub fn docs_url(path: &str) -> Option<String> {
    if !is_doc_ext(path) {
        return None;
    }
    let mut url = Url::parse("duopulse://docs").ok()?;
    url.query_pairs_mut().append_pair("src", path);
    Some(url.to_string())
}

/// Путь из канонического URL вкладки-просмотрщика (оборотная сторона
/// docs_url): None — не docs-вкладка или без src.
pub fn src_of_docs_url(url: &Url) -> Option<String> {
    if url.host_str() != Some("docs") {
        return None;
    }
    url.query_pairs()
        .find(|(k, _)| k == "src")
        .map(|(_, v)| v.into_owned())
}

/// Ответ docs.read_chunk/mobile_docx_chunk: base64-кусок, следующий offset
/// и полный размер.
#[derive(Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DocsChunkResult {
    pub data: String,
    pub next: u64,
    pub total: u64,
}

/// Общая часть кусков (docs.read_chunk и mobile_docx_chunk): позиционное
/// чтение своего куска (duopulse-260: не перечитывать весь файл на каждый
/// кусок), base64 — прямой энкодер (модуль общий с мобильной либой, где
/// subtitles только на мобильных таргетах; промежуточные куски кратны
/// трём — без padding, duopulse-260). Расширение вызывающий проверяет сам
/// (десктоп — .docx/.doc, мобильный — только cache/docx).
pub fn read_chunk(path: &str, offset: u64) -> Result<(String, u64, u64), String> {
    use base64::Engine as _;
    let mut f = std::fs::File::open(path).map_err(|e| format!("прочитать {path}: {e}"))?;
    let total = f
        .metadata()
        .map_err(|e| format!("прочитать {path}: {e}"))?
        .len();
    if offset >= total {
        return Err(format!("offset {offset} за концом файла ({total})"));
    }
    f.seek(SeekFrom::Start(offset))
        .map_err(|e| format!("прочитать {path}: {e}"))?;
    let want = CHUNK_LEN.min(total - offset) as usize;
    let mut buf = vec![0u8; want];
    let mut got = 0;
    while got < want {
        match f.read(&mut buf[got..]) {
            Ok(0) => break,
            Ok(n) => got += n,
            Err(e) => return Err(format!("прочитать {path}: {e}")),
        }
    }
    let data = base64::engine::general_purpose::STANDARD.encode(&buf[..got]);
    Ok((data, offset + got as u64, total))
}

/// Расширение документа просмотрщика (Word/Excel)? (проверка пути для
/// docs.context/docs.read_chunk — параметр приходит со страницы, чужие
/// расширения не читаем).
pub fn is_word_path(path: &str) -> bool {
    is_doc_ext(path)
}

/// Декодирование base64 для записи файлов (docs.write_file десктопа и
/// мобильного сохранения duopulse-265): одна реализация на обе ветки.
pub fn decode_base64(data: &str) -> Result<Vec<u8>, String> {
    use base64::Engine as _;
    base64::engine::general_purpose::STANDARD
        .decode(data.trim())
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn docs_url_roundtrip() {
        let url = docs_url("C:\\Документы\\заява до суду.docx").expect("docx — URL");
        assert!(url.starts_with("duopulse://docs?src="), "{url}");
        let parsed = Url::parse(&url).unwrap();
        assert_eq!(parsed.host_str(), Some("docs"));
        assert_eq!(
            src_of_docs_url(&parsed).as_deref(),
            Some("C:\\Документы\\заява до суду.docx")
        );
        // расширение без учёта регистра, .doc тоже адресуется (страница
        // покажет подсказку о старом формате)
        let doc = docs_url("D:/old.Doc").expect(".Doc — URL");
        assert!(doc.starts_with("duopulse://docs?src="));
        // таблицы Excel — та же страница-просмотрщик (duopulse-359; страница
        // различает Word/Excel по содержимому zip: «Звірка *.xls» с xlsx-
        // начинкой открывается таблицей)
        for name in ["Звірка 2026_12_29.xls", "книга.XLSX", "table.Xls"] {
            let sheet = docs_url(&format!("D:\\NovaGrid\\tests\\{name}"))
                .unwrap_or_else(|| panic!("{name} — URL"));
            assert!(sheet.starts_with("duopulse://docs?src="), "{name}");
        }
        // чужие расширения не превращаются в docs-вкладку
        assert!(docs_url("C:\\Docs\\report.pdf").is_none());
        assert!(docs_url("C:\\Docs\\notes.txt").is_none());
        // URL-версия вкладки с «/»-хвостом тоже читается (сериализация Url
        // внутренних адресов, карточка 048)
        let with_slash = Url::parse("duopulse://docs/?src=x.docx").unwrap();
        assert_eq!(src_of_docs_url(&with_slash).as_deref(), Some("x.docx"));
        // не-docs внутренние адреса — None
        let other = Url::parse("duopulse://history").unwrap();
        assert_eq!(src_of_docs_url(&other), None);
    }

    #[test]
    fn word_paths_accepted() {
        assert!(is_word_path("a.DOCX"));
        assert!(is_word_path("/data/x/y.docx"));
        // таблицы Excel принимает тот же просмотрщик (duopulse-359)
        assert!(is_word_path("звітка.XLS"));
        assert!(is_word_path("/data/x/knyha.xlsx"));
        assert!(!is_word_path("a.pdf"));
        assert!(!is_word_path("a.csv"));
        assert!(!is_word_path("без расширения"));
    }

    #[test]
    fn read_chunk_pieces_and_bounds() {
        let dir = std::env::temp_dir().join("duopulse-docs-chunk-test");
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("документ.docx");
        // больше двух кусков: позиционное чтение и точная склейка
        let blob: Vec<u8> = (0..(CHUNK_LEN as usize * 2 + 123) as u32)
            .map(|i| (i % 251) as u8)
            .collect();
        std::fs::write(&file, &blob).unwrap();
        let path = file.to_string_lossy().into_owned();
        let mut offset = 0u64;
        let mut got: Vec<u8> = Vec::new();
        loop {
            let (data, next, total) = read_chunk(&path, offset).unwrap();
            assert_eq!(total, blob.len() as u64);
            use base64::Engine as _;
            got.extend(base64::engine::general_purpose::STANDARD.decode(data).unwrap());
            offset = next;
            if offset >= total {
                break;
            }
        }
        assert_eq!(got, blob);
        // за концом файла — внятная ошибка
        assert!(read_chunk(&path, blob.len() as u64).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
