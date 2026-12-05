//! Многослойные .ico ярлыков установленных сайтов (duopulse-255, жалоба
//! «иконка у всех как у дуо пульса»): до 255 ярлык получал ОДНУ PNG-запись
//! 256×256 (png_to_ico в mod.rs) — Explorer мелкие виды (16–32 px «Пуска»,
//! таскбара, списка) на части сборок Windows рендерит такой контейнер
//! плохо/никак, а ряд сайтов (например, ru.wikipedia.org) вообще не давал
//! скачать иконку — ярлык оставался с иконкой exe DuoPulse.
//!
//! Теперь: байты иконки сайта (PNG/GIF/JPEG/ICO/WEBP) декодируются крейтом
//! `image`, крупнейший кадр ресайзится в лестницу размеров, контейнер
//! собирается по рецепту Chrome:
//! - 16–48 px — BMP-записи (BITMAPINFOHEADER с маской AND — максимальная
//!   совместимость со старыми видами Explorer);
//! - 64–256 px — PNG-записи (компактно, поддерживается с Vista).
//! Апскейл не делаем: размеры только ≤ исходной стороны (иконки 32×32
//! дают записи до 32, не мыльную «256»); окно и ярлык берут ближайший слой.

use std::io::Cursor;

/// Лестница размеров ярлыка: BMP-записи до 48, PNG — крупнее (рецепт Chrome).
const BMP_SIZES: &[u32] = &[16, 24, 32, 48];
const PNG_SIZES: &[u32] = &[64, 96, 128, 256];

/// Самая крупная сторона декодированной иконки.
fn largest_frame_dim(bytes: &[u8]) -> Option<u32> {
    let reader = image::ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .ok()?;
    let (w, h) = reader.into_dimensions().ok()?;
    Some(w.max(h))
}

/// Декодировать байты → RGBA8: `load_from_memory` даёт лучший кадр — ICO
/// выбирает крупнейшую запись, GIF — первый кадр (для иконки достаточно),
/// PNG/JPEG/WEBP — сам кадр. None — формат не декодируется (SVG и пр.).
/// Публичный для иконки класса окна приложения (webapps::window).
pub(crate) fn decode_rgba(bytes: &[u8]) -> Option<image::RgbaImage> {
    image::load_from_memory(bytes).ok().map(|i| i.to_rgba8())
}

/// BMP-запись ICO (XOR 32bpp сверху-вниз нельзя — снизу-вверх + AND-маска).
/// Высота заголовка удвоена (XOR + AND), палитры нет (32bpp), строки
/// выровнены на 4 байта (для квадратных 16–48 — уже кратны).
fn bmp_entry(pixels: &image::RgbaImage, size: u32) -> Vec<u8> {
    let data = pixels
        .pixels()
        .flat_map(|p| [p[2], p[1], p[0], p[3]]) // RGBA → BGRA
        .collect::<Vec<u8>>();
    let row = (size * 4) as usize;
    let and_row = ((size as usize + 31) / 32) * 4;
    let mut out = Vec::with_capacity(40 + data.len() + and_row * size as usize);
    // BITMAPINFOHEADER: biHeight = 2×size (XOR + AND), biCompression = 0
    out.extend_from_slice(&40u32.to_le_bytes());
    out.extend_from_slice(&size.to_le_bytes());
    out.extend_from_slice(&(size * 2).to_le_bytes());
    out.extend_from_slice(&[1, 0]); // biPlanes
    out.extend_from_slice(&[32, 0]); // biBitCount
    out.extend_from_slice(&0u32.to_le_bytes()); // BI_RGB
    out.extend_from_slice(&((data.len() + and_row * size as usize) as u32).to_le_bytes());
    out.extend_from_slice(&[0; 16]); // ppm/цвета/важные — нули
    debug_assert_eq!(row * size as usize, data.len());
    out.extend_from_slice(&data);
    // AND-маска: альфа уже в XOR — все нули (прозрачность по маске не нужна)
    out.extend(std::iter::repeat(0u8).take(and_row * size as usize));
    out
}

/// PNG-запись ICO: байты PNG без перекодирования (запись ≤ 256 px).
fn png_entry(pixels: &image::RgbaImage, size: u32) -> Option<Vec<u8>> {
    let mut png = Vec::new();
    let enc = image::ImageEncoder::write_image(
        image::codecs::png::PngEncoder::new(Cursor::new(&mut png)),
        pixels.as_raw(),
        size,
        size,
        image::ExtendedColorType::Rgba8,
    );
    enc.ok()?;
    Some(png)
}

/// Собрать многослойный .ico из байтов иконки сайта. None — не декодируется
/// (SVG/битые байты — кандидат пропускается, пробуем следующий). Апскейла
/// нет: лестница обрезана по крупнейшей стороне исходника.
pub fn build_multi_ico(bytes: &[u8]) -> Option<Vec<u8>> {
    let img = decode_rgba(bytes)?;
    let (w, h) = img.dimensions();
    let max_dim = w.max(h);
    if max_dim == 0 {
        return None;
    }
    // выравнивание на квадрат: иконки бывают прямоугольные (192×100 и пр.) —
    // центрируем на прозрачном квадрате max_dim×max_dim
    let square = if w == h && max_dim > 0 {
        img
    } else {
        let mut canvas = image::RgbaImage::new(max_dim, max_dim);
        let ox = (max_dim - w) / 2;
        let oy = (max_dim - h) / 2;
        image::imageops::overlay(&mut canvas, &img, ox as i64, oy as i64);
        canvas
    };
    let mut entries: Vec<(u32, Vec<u8>)> = Vec::new();
    let mut sizes: Vec<u32> = BMP_SIZES
        .iter()
        .chain(PNG_SIZES)
        .copied()
        .filter(|&s| s <= max_dim)
        .collect();
    if sizes.is_empty() {
        // исходник мельче 16 — один слой ближайшего меньшего (масштаб вниз)
        sizes.push(max_dim.min(256).max(1));
    }
    for size in sizes {
        let frame = if size == max_dim {
            square.clone()
        } else {
            image::imageops::resize(
                &square,
                size,
                size,
                image::imageops::FilterType::Lanczos3,
            )
        };
        let payload = if size <= 48 {
            bmp_entry(&frame, size)
        } else {
            png_entry(&frame, size)?
        };
        entries.push((size, payload));
    }
    Some(assemble_ico(&entries))
}

/// ICO-контейнер из записей: ICONDIR + ICONDIRENTRY на слой (width=height=0
/// означает 256), данные следуют за таблицей.
fn assemble_ico(entries: &[(u32, Vec<u8>)]) -> Vec<u8> {
    let mut out = Vec::new();
    out.extend_from_slice(&[0, 0, 1, 0]); // ICONDIR: тип 1
    out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
    let mut offset = 6 + entries.len() * 16;
    for &(size, ref payload) in entries {
        let dim = if size >= 256 { 0u8 } else { size as u8 };
        out.extend_from_slice(&[dim, dim, 0, 0]); // ширина/высота/цвета
        out.extend_from_slice(&[1, 0, 32, 0]); // планы/бит/сдвиг не нужен
        out.extend_from_slice(&(payload.len() as u32).to_le_bytes());
        out.extend_from_slice(&(offset as u32).to_le_bytes());
        offset += payload.len();
    }
    for (_, payload) in entries {
        out.extend_from_slice(payload);
    }
    out
}

/// Число слоёв и размеры ICO-контейнера (диагностика/тесты): запись
/// width=0 → 256. None — не ICO.
pub fn ico_layers(bytes: &[u8]) -> Option<Vec<u32>> {
    if !bytes.starts_with(&[0, 0, 1, 0]) {
        return None;
    }
    let count = u16::from_le_bytes([bytes[4], bytes[5]]) as usize;
    if bytes.len() < 6 + count * 16 {
        return None;
    }
    Some(
        (0..count)
            .map(|i| {
                let dim = bytes[6 + i * 16];
                if dim == 0 {
                    256
                } else {
                    dim as u32
                }
            })
            .collect(),
    )
}

/// Человекочитаемая сводка исходника для журнала установки (stderr).
pub fn describe_source(bytes: &[u8]) -> String {
    let format = image::guess_format(bytes)
        .map(|f| format!("{f:?}"))
        .unwrap_or_else(|_| "unknown".into());
    let dim = largest_frame_dim(bytes)
        .map(|d| format!("{d}px"))
        .unwrap_or_else(|| "?px".into());
    format!("{format} {dim}")
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Крошечный PNG N×N (image-крейт в dev — рисуем вручную: минимальный
    /// валидный PNG с одним пикселем не годится — нужен размер ≥16, потому
    /// тестовые слои считаем от 16).
    fn png_of(size: u32, color: [u8; 4]) -> Vec<u8> {
        let img = image::RgbaImage::from_pixel(size, size, image::Rgba(color));
        let mut out = Vec::new();
        image::ImageEncoder::write_image(
            image::codecs::png::PngEncoder::new(Cursor::new(&mut out)),
            img.as_raw(),
            size,
            size,
            image::ExtendedColorType::Rgba8,
        )
        .unwrap();
        out
    }

    #[test]
    fn multi_ico_has_bmp_and_png_layers() {
        let ico = build_multi_ico(&png_of(256, [200, 100, 50, 255])).unwrap();
        let layers = ico_layers(&ico).unwrap();
        assert_eq!(
            layers,
            vec![16, 24, 32, 48, 64, 96, 128, 256],
            "полная лестница от 256-исходника"
        );
        // BMP-записи ≤48: BITMAPINFOHEADER с биHeight = 2×size (XOR+AND)
        for (i, &size) in layers.iter().take(4).enumerate() {
            let off = u32::from_le_bytes(
                ico[6 + i * 16 + 12..6 + i * 16 + 16]
                    .try_into()
                    .unwrap(),
            ) as usize;
            assert_eq!(&ico[off..off + 4], &40u32.to_le_bytes(), "biSize");
            // biHeight — offset 8..12 заголовка (после biSize/biWidth)
            assert_eq!(&ico[off + 8..off + 12], &(size * 2).to_le_bytes());
        }
        // PNG-записи: сигнатура в полезной нагрузке
        let off256 = u32::from_le_bytes(
            ico[6 + 7 * 16 + 12..6 + 7 * 16 + 16].try_into().unwrap(),
        ) as usize;
        assert_eq!(&ico[off256..off256 + 4], &[0x89, b'P', b'N', b'G']);
    }

    #[test]
    fn multi_ico_no_upscale_small_source() {
        // favicon 32×32 — только слои до 32 (без мыльного «256»)
        let ico = build_multi_ico(&png_of(32, [1, 2, 3, 255])).unwrap();
        assert_eq!(ico_layers(&ico).unwrap(), vec![16, 24, 32]);
    }

    #[test]
    fn multi_ico_rectangular_source_is_squared() {
        // 100×40 → квадрат 100, слои ≤100
        let img = image::RgbaImage::from_pixel(100, 40, image::Rgba([9, 9, 9, 255]));
        let mut src = Vec::new();
        image::ImageEncoder::write_image(
            image::codecs::png::PngEncoder::new(Cursor::new(&mut src)),
            img.as_raw(),
            100,
            40,
            image::ExtendedColorType::Rgba8,
        )
        .unwrap();
        let ico = build_multi_ico(&src).unwrap();
        assert_eq!(ico_layers(&ico).unwrap(), vec![16, 24, 32, 48, 64, 96]);
    }

    #[test]
    fn multi_ico_rejects_garbage() {
        assert!(build_multi_ico(b"not an image").is_none());
        assert!(build_multi_ico(&[]).is_none());
    }

    #[test]
    fn ico_layers_parses_only_valid_containers() {
        // полный мини-ICO: заголовок + одна запись 16px + 4 байта данных
        let mut mini = vec![0, 0, 1, 0, 1, 0];
        mini.extend_from_slice(&[16, 16, 0, 0, 1, 0, 32, 0]);
        mini.extend_from_slice(&4u32.to_le_bytes());
        mini.extend_from_slice(&22u32.to_le_bytes());
        mini.extend_from_slice(&[0xDE, 0xAD, 0xBE, 0xEF]);
        assert_eq!(ico_layers(&mini).unwrap(), vec![16]);
        // усечённый/битый — не ICO
        assert_eq!(ico_layers(&[0, 0, 1, 0, 1, 0]), None, "только заголовок");
        assert_eq!(ico_layers(&[]), None);
        assert_eq!(ico_layers(b"PNG...."), None);
        // width=0 → 256 (запись крупного слоя)
        let mut big = vec![0, 0, 1, 0, 1, 0];
        big.extend_from_slice(&[0, 0, 0, 0, 1, 0, 32, 0]);
        big.extend_from_slice(&4u32.to_le_bytes());
        big.extend_from_slice(&22u32.to_le_bytes());
        big.extend_from_slice(&[0, 0, 0, 0]);
        assert_eq!(ico_layers(&big).unwrap(), vec![256]);
    }

    #[test]
    fn describe_source_reports_format_and_dim() {
        let s = describe_source(&png_of(64, [0, 0, 0, 255]));
        assert!(s.contains("Png"), "формат: {s}");
        assert!(s.contains("64"), "размер: {s}");
    }
}
