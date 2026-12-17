package cz.vlakmistr.mlkittest;

import android.app.Activity;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Point;
import android.graphics.Rect;
import android.os.Bundle;
import android.util.Log;
import com.google.android.gms.tasks.Tasks;
import com.google.mlkit.vision.common.InputImage;
import com.google.mlkit.vision.text.Text;
import com.google.mlkit.vision.text.TextRecognition;
import com.google.mlkit.vision.text.TextRecognizer;
import com.google.mlkit.vision.text.latin.TextRecognizerOptions;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;

// Zkušební čtení fotek čísel vozů vestavěnou čtečkou Googlu (ML Kit Text Recognition v2, model v aplikaci).
// Vstup: <externí soubory aplikace>/in/*.jpg, výstup: out.json (řádky a slova s polohou, jistotou a sklonem, čas).
public class MainActivity extends Activity {
    static final String TAG = "MLKITTEST";

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        new Thread(this::run).start();
    }

    static JSONArray box(Rect r) {
        JSONArray a = new JSONArray();
        if (r != null) a.put(r.left).put(r.top).put(r.width()).put(r.height());
        return a;
    }

    static JSONArray pts(Point[] p) {
        JSONArray a = new JSONArray();
        if (p != null) for (Point q : p) a.put(new JSONArray().put(q.x).put(q.y));
        return a;
    }

    static JSONObject part(String text, float conf, float angle, Rect r, Point[] p) throws JSONException {
        JSONObject o = new JSONObject();
        o.put("text", text);
        o.put("conf", (double) conf);
        o.put("angle", (double) angle);
        o.put("box", box(r));
        o.put("pts", pts(p));
        return o;
    }

    void run() {
        File dir = getFilesDir();
        File[] files = new File(dir, "in").listFiles((d, n) -> n.endsWith(".jpg"));
        if (files == null) { Log.e(TAG, "chybí složka in"); return; }
        Arrays.sort(files);
        TextRecognizer rec = TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS);
        JSONArray out = new JSONArray();
        try {
            if (files.length > 0) Tasks.await(rec.process(InputImage.fromBitmap(BitmapFactory.decodeFile(files[0].getPath()), 0)));
            for (File f : files) {
                Bitmap bmp = BitmapFactory.decodeFile(f.getPath());
                long t0 = System.nanoTime();
                Text t = Tasks.await(rec.process(InputImage.fromBitmap(bmp, 0)));
                long ms = (System.nanoTime() - t0) / 1000000;
                JSONObject o = new JSONObject();
                o.put("name", f.getName());
                o.put("w", bmp.getWidth());
                o.put("h", bmp.getHeight());
                o.put("ms", ms);
                JSONArray lines = new JSONArray();
                for (Text.TextBlock bl : t.getTextBlocks()) {
                    for (Text.Line ln : bl.getLines()) {
                        JSONObject l = part(ln.getText(), ln.getConfidence(), ln.getAngle(), ln.getBoundingBox(), ln.getCornerPoints());
                        JSONArray els = new JSONArray();
                        for (Text.Element e : ln.getElements()) els.put(part(e.getText(), e.getConfidence(), e.getAngle(), e.getBoundingBox(), e.getCornerPoints()));
                        l.put("els", els);
                        lines.put(l);
                    }
                }
                o.put("lines", lines);
                out.put(o);
                Log.i(TAG, f.getName() + " " + ms + " ms, " + lines.length() + " řádků");
                bmp.recycle();
            }
            try (FileOutputStream w = new FileOutputStream(new File(dir, "out.json"))) {
                w.write(out.toString().getBytes(StandardCharsets.UTF_8));
            }
            Log.i(TAG, "DONE " + out.length());
        } catch (Exception e) {
            Log.e(TAG, "chyba", e);
        }
    }
}
