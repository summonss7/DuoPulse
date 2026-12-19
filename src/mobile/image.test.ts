// Тесты чистых функций мобильного просмотрщика изображений (duopulse-286):
// адрес страницы по имени копии (один сегмент пути, кириллица/пробелы/«#»
// кодируются), имя копии из пути хелпера. Маркеры busy/noperm — общие с PDF,
// их тесты в pdf.test.ts.
import { describe, expect, it } from "vitest";
import { IMAGE_HOST, imageFileName, mobileImageUrl } from "./image";

describe("imageFileName", () => {
  it("последний сегмент пути хелпера", () => {
    expect(
      imageFileName("/data/user/0/dev.duopulse.mobile/cache/image/0123456789abcdef-фото.JPG"),
    ).toBe("0123456789abcdef-фото.JPG");
    expect(imageFileName("/data/cache/image/a b.png")).toBe("a b.png");
    expect(imageFileName("photo.png")).toBe("photo.png");
  });

  it("имя без разделителей не теряет «-» и точки", () => {
    expect(imageFileName("C:\\Users\\Артём\\Pictures\\IMG-0001.heic.jpg")).toBe("IMG-0001.heic.jpg");
    expect(imageFileName("x\\y/последний-сегмент.png")).toBe("последний-сегмент.png");
  });
});

describe("mobileImageUrl", () => {
  it("https на псевдохосте перехвата, имя — один сегмент", () => {
    expect(mobileImageUrl("0123456789abcdef-photo.jpg")).toBe(
      `https://${IMAGE_HOST}/0123456789abcdef-photo.jpg`,
    );
    expect(IMAGE_HOST).toBe("duopulseimage.localhost");
  });

  it("кириллица, пробелы, «#» и «?» в имени не ломают адрес", () => {
    const name = "0123456789abcdef-фото #1 (копия)?.JPG";
    const url = mobileImageUrl(name);
    expect(url.startsWith(`https://${IMAGE_HOST}/`)).toBe(true);
    expect(url).not.toMatch(/[ ?#]/);
    expect(decodeURIComponent(url.slice(`https://${IMAGE_HOST}/`.length))).toBe(name);
  });

  it("адрес оканчивается на /raw/… только если так построили — /raw/ в начале не появляется", () => {
    // страница = /<имя>; байты (/raw/<имя>) строит сама страница в Kotlin
    const url = new URL(mobileImageUrl("abc-raw.png"));
    expect(url.pathname).toBe("/abc-raw.png");
    expect(url.host).toBe(IMAGE_HOST);
  });
});
