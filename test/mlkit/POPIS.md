# Dnešní čtečka a vestavěná čtečka Googlu (ML Kit)

Měření ze 17. 12. 2026 (sezení Závad vozů / Vlakmistra) jako podklad pro případnou verzi aplikace
do Google Play / App Store s nativní čtečkou. Obě čtečky dostanou stejné snímky a jejich text jde
přes stejná pravidla (`numberCandidates` z js/model.js), verdikty jako test/vse.js.

- **Dnešní čtečka:** PaddleOCR v ONNX Runtime Web (js/ocr.js).
- **Čtečka Googlu:** ML Kit Text Recognition v2 (`com.google.mlkit:text-recognition:16.0.1`, model přibalený
  v aplikaci), zkušební aplikace `aplikace/` v emulátoru Androidu.
- **Snímky:** 113 fotek z test/img (cisla_wa 20, cisla_1103 20, cisla_archiv 73). Každá jako celá fotka
  („Vyfotit“, detekce 1600 px) a jako napodobený živý obraz skeneru 1056 × 1920 s číslem na ~69 % šířky
  („celý obraz“, detekce LIVE_DET 1280 px, s twoSure). Bez paměti vozů, pokud není řečeno jinak.

## Výsledek 17. 12.

| Přečteno správně | Dnešní čtečka | ML Kit (řádky) |
|---|---|---|
| celý obraz, 113 fotek | 101 | 96 |
| Vyfotit, 113 fotek | 95 | 95 |
| celý obraz, 40 fotek (cisla_wa + cisla_1103 – sada z komentáře scanner.js) | 36 | 34 |
| celý obraz, vůz v paměti vozů | 108 | 107 |
| celý obraz, vůz mimo paměť (ostatní ano) | 101 + 6 nabídnuto | 96 + 9 nabídnuto |
| špatné číslo přijaté jako jisté | 0 | 0 |

- Aspoň jedna z obou čteček přečetla 104 ze 113 (celý obraz).
- ML Kit po slovech místo po řádcích: celý obraz stejně (96), Vyfotit hůř (90).
- **Rychlost** ve stejném emulátoru (Medium Phone API 37, `hw.cpu.ncore=1`), celý obraz, prvních 10 snímků
  cisla_1103: ML Kit medián ~1 s, dnešní čtečka v Chromu emulátoru ~15 s → asi 15× rychlejší. Telefon je
  mnohem rychlejší než jednojádrový emulátor, v telefonu neměřeno (dnešní čtečka v telefonu 0,5–2,7 s).
- Pravidla jsou laděná na PaddleOCR. ML Kit spojuje kusy jinak („Fals o90-2“, „Faccpp 290“) a plete
  písmena s číslicemi („S655 043- 9“ místo 6655 043-9); u 11 ze 17 nepřečtených fotek číslice měl.
- Čtení rukopisu (js/rukopis/dekoder.js v Závadách) potřebuje pravděpodobnosti znaků a omezení povolených
  znaků – s ML Kit nejde, zůstalo by na ONNX.

Měřeno kódem čtečky Závad vozů (js/ocr.js, js/model.js – pro čtení čísel shodné s Výkazem vozů). Z této
složky s kódem Výkazu vozů vyšla čísla ML Kit stejná; celé čtení dnešní čtečkou odtud zopakované nebylo.

## Soubory

- `aplikace/` – projekt Androidu: MainActivity přečte všechny `files/in/*.jpg` v úložišti aplikace
  a zapíše `files/out.json` (řádky a slova s textem, jistotou, úhlem, obdélníkem a rohy; čas v ms).
- `priprav.sh` + `obraz.swift` – snímky do `test/img/_mlkit/vstup` (226 souborů, ~70 MB).
- `mereni.html` + `mereni.js` – vyhodnocení (tlačítko Změřit; `cas()` pro rychlost v emulátoru).
- `test/img/_mlkit/mlkit.json` – výsledek ML Kit ze 17. 12. (test/img je v .gitignore).

## Jak měření zopakovat

1. Snímky (z kořene projektu):
   ```bash
   sh test/mlkit/priprav.sh
   ```
2. Sestavit zkušební aplikaci. Potřebuje Android SDK (platforma android-37), JDK z Android Studia a Gradle 9.6.0
   (`~/.gradle/manual/gradle-9.6.0`, stažený 17. 12.; jinak si ho `./gradlew` stáhne sám). Do
   `aplikace/local.properties` napsat `sdk.dir=/Users/<uživatel>/Library/Android/sdk`.
   ```bash
   cd test/mlkit/aplikace && JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home" ~/.gradle/manual/gradle-9.6.0/bin/gradle --no-daemon assembleDebug
   ```
3. Emulátor (Medium_Phone_API_37.0), instalace, snímky do úložiště aplikace, spuštění:
   ```bash
   adb install -r test/mlkit/aplikace/app/build/outputs/apk/debug/app-debug.apk
   COPYFILE_DISABLE=1 tar cf /tmp/vstup.tar -C test/img/_mlkit/vstup . && adb push /tmp/vstup.tar /data/local/tmp/
   adb shell "cat /data/local/tmp/vstup.tar | run-as cz.vlakmistr.mlkittest sh -c 'rm -rf files/in && mkdir -p files/in && cd files/in && tar xf -'"
   adb logcat -c && adb shell am start -n cz.vlakmistr.mlkittest/.MainActivity
   ```
   Počkat na `DONE 226` v `adb logcat -s MLKITTEST` (~7 min) a stáhnout výsledek:
   ```bash
   adb exec-out run-as cz.vlakmistr.mlkittest cat files/out.json > test/img/_mlkit/mlkit.json
   ```
4. Vyhodnocení: `python3 test/server.py 8771`, otevřít http://localhost:8771/test/mlkit/mereni.html, Změřit
   (dnešní čtečka přečte 226 snímků, na Macu ~10 min). Po snímcích je výsledek v `window.__rows`.
5. Rychlost dnešní čtečky na stejném stroji: `adb reverse tcp:8771 tcp:8771`, v Chromu emulátoru otevřít
   http://localhost:8771/test/mlkit/mereni.html a v konzoli (CDP, .claude/android/cdp.py v Závadách)
   `import('/test/mlkit/mereni.js').then((m) => m.cas(['1103__obraz__1.jpg', …]))`.
6. Úklid: `adb uninstall cz.vlakmistr.mlkittest`, `adb shell rm /data/local/tmp/vstup.tar`.

## Pasti

- `adb push` do `/sdcard/Android/data/<balík>/files` aplikace na Androidu 37 nevidí → `getFilesDir()` a `run-as`.
- tar z Macu bez `COPYFILE_DISABLE=1` přibalí soubory `._*` → `InputImage.fromBitmap` spadne na null.
- Systém emulátoru po dlouhém čtení jednou spadl (DeadSystemException, `cmd: Can't find service: activity`)
  → `adb emu kill` a spustit znovu.
- Stránka ve skrytém panelu náhledu nebo na pozadí běží pomaleji – časy z ní nejsou měřítkem.
