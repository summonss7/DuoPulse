// duopulse-338: авто-пропуск рекламы YouTube — затемнение держится, пока
// реклама не подтверждена контентом (жалоба «в начале видео реклама несколько
// раз проскакивает»: между роликами пода YouTube снимает ad-showing на
// мгновение, и следующая реклама успевала показать кадр и звук).
// DOM — happy-dom; скрипт — тот же initialization_script, что встраивает Core.
// Один тест на файл: скрипт ставит на window флаг «уже установлен» и держит
// наблюдателя body — повторная установка в том же документе невозможна.
// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

// vitest запускается из корня проекта
const SOURCE = readFileSync(join(process.cwd(), "content", "ad-skip.js"), "utf8");

describe("ad-skip: затемнение между роликами пода", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("класс ушёл на мгновение — картинка и звук закрыты; контент пошёл — открыты", async () => {
    vi.useFakeTimers();
    (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(
      "https://www.youtube.com/watch?v=abc123",
    );
    document.body.innerHTML = '<div id="movie_player"><video></video></div>';
    const player = document.getElementById("movie_player") as HTMLDivElement;
    const video = player.querySelector("video") as HTMLVideoElement & { currentTime: number };
    let time = 12;
    Object.defineProperty(video, "currentTime", { get: () => time, configurable: true });
    video.muted = false;
    (0, eval)(SOURCE);
    const step = async (ms: number): Promise<void> => {
      await vi.advanceTimersByTimeAsync(ms);
    };
    // [видимость, заглушён?, скорость]
    const av = () => [video.style.visibility, String(video.muted), video.playbackRate];

    // реклама началась: затемнение, тишина, разгон, кнопка
    player.classList.add("ad-showing");
    await step(1);
    expect(av()).toEqual(["hidden", "true", 16]);
    expect(player.querySelector(".duopulse-ad-skip")).toBeTruthy();

    // YouTube снял класс между роликами пода: скорость возвращена (контент не
    // идёт разгоном), картинка и звук ЗАКРЫТЫ — даже когда прошло 150 мс
    player.classList.remove("ad-showing");
    await step(1);
    expect(video.playbackRate).toBe(1);
    expect(av()).toEqual(["hidden", "true", 1]);
    await step(150);
    expect(av()).toEqual(["hidden", "true", 1]);

    // следующий ролик пода (класс вернулся до подтверждения): без мигания
    player.classList.add("ad-showing");
    await step(200);
    expect(av()).toEqual(["hidden", "true", 16]);

    // под кончился: класс снят, таймлайн контента идёт — открываем не раньше
    // минимума (предыдущий код открыл бы мгновенно)
    player.classList.remove("ad-showing");
    await step(1);
    time += 0.5;
    await step(200);
    expect(av()).toEqual(["hidden", "true", 1]);
    await step(150);
    expect(av()).toEqual(["", "false", 1]);
    expect(player.querySelector(".duopulse-ad-skip")).toBeNull();

    // повторная реклама после открытия — снова затемняется
    player.classList.add("ad-showing");
    await step(1);
    expect(av()).toEqual(["hidden", "true", 16]);
  });

  it("прогресс не распознан — страховка открывает картинку и звук", async () => {
    vi.useFakeTimers();
    // в том же документе скрипт уже стоит: флаг сброшен, повторной установки нет —
    // проверяем таймеры прошлого экземпляра: новая реклама после открытия
    const player = document.getElementById("movie_player") as HTMLDivElement;
    const video = player.querySelector("video") as HTMLVideoElement;
    player.classList.add("ad-showing");
    await vi.advanceTimersByTimeAsync(1);
    expect(video.style.visibility).toBe("hidden");
    // класс снят, таймлайн стоит (буфер после пода) — через 1,5 с открываем
    player.classList.remove("ad-showing");
    await vi.advanceTimersByTimeAsync(1000);
    expect(video.style.visibility).toBe("hidden");
    await vi.advanceTimersByTimeAsync(600);
    expect(video.style.visibility).toBe("");
    expect(video.muted).toBe(false);
  });
});
