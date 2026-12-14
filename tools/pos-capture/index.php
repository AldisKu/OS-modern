<?php
/**
 * "What was printed" viewer for the test environment (TEST TOOL, LAN only).
 * Lists every job captured by the CUPS queues PDFKASSE / PDFBAR (see backend pos-capture):
 * preview image, PDF, decoded text, raw ESC/POS download. Auto-refreshes every 5 s.
 *
 *   /printed/                      page            ?queue=PDFBAR   filter      ?limit=50   number of jobs
 *   /printed/?json=1               machine readable list incl. decoded text (for automated tests)
 *   POST clear=1 (button)          deletes all captured files (test hygiene)
 */
$SPOOL = '/var/spool/pos-capture';
$FILES = 'printed-files';                      // Apache alias to $SPOOL (same vhost)
$QUEUES = ['PDFKASSE' => 'Kasse (Javaprinter instance 2)', 'PDFBAR' => 'Bar (Javaprinter instance 3)'];

if ($_SERVER['REQUEST_METHOD'] === 'POST' && ($_POST['clear'] ?? '') === '1') {
    foreach (array_keys($QUEUES) as $q) {
        foreach (glob("$SPOOL/$q/*") ?: [] as $f) {
            if (is_file($f) && preg_match('/\.(bin|pdf|png|txt|tmp)$/', $f)) { @unlink($f); }
        }
    }
    header('Location: ./');
    exit;
}

$filter = $_GET['queue'] ?? '';
$limit = max(1, min(500, (int)($_GET['limit'] ?? 60)));
$jobs = [];
foreach (array_keys($QUEUES) as $q) {
    if ($filter !== '' && $filter !== $q) { continue; }
    foreach (glob("$SPOOL/$q/*.bin") ?: [] as $bin) {
        $base = substr($bin, 0, -4);
        $name = basename($base);
        $time = null;
        if (preg_match('/^(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)-j(\w+)/', $name, $m)) {
            $time = "$m[1]-$m[2]-$m[3] $m[4]:$m[5]:$m[6]";
        }
        $txt = is_file("$base.txt") ? (string)file_get_contents("$base.txt", false, null, 0, 20000) : '';
        $jobs[] = [
            'queue' => $q, 'name' => $name, 'time' => $time, 'bytes' => filesize($bin),
            'has_pdf' => is_file("$base.pdf"), 'has_png' => is_file("$base.png"),
            'url' => ["bin" => "/$FILES/$q/$name.bin", "pdf" => "/$FILES/$q/$name.pdf", "png" => "/$FILES/$q/$name.png", "txt" => "/$FILES/$q/$name.txt"],
            'text' => $txt,
        ];
    }
}
usort($jobs, fn($a, $b) => strcmp($b['name'], $a['name']));
$total = count($jobs);
$jobs = array_slice($jobs, 0, $limit);

if (isset($_GET['json'])) {
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode(['total' => $total, 'jobs' => $jobs], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}
$h = fn($s) => htmlspecialchars((string)$s, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
$counts = [];
foreach (array_keys($QUEUES) as $q) { $counts[$q] = count(glob("$SPOOL/$q/*.bin") ?: []); }
?><!doctype html>
<html lang="de"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<?php if (!isset($_GET['norefresh'])): ?><meta http-equiv="refresh" content="5"><?php endif; ?>
<title>Gedruckt (Test)</title>
<style>
 body{font:15px system-ui,sans-serif;margin:16px;background:#f3f3f3;color:#222}
 h1{font-size:20px;margin:0 0 4px} .sub{color:#666;margin-bottom:12px}
 .bar a,.bar button{display:inline-block;margin:0 6px 8px 0;padding:6px 12px;border:1px solid #888;border-radius:6px;background:#fff;color:#222;text-decoration:none;font:inherit;cursor:pointer}
 .bar a.on{background:#222;color:#fff}
 .grid{display:flex;flex-wrap:wrap;gap:14px;align-items:flex-start}
 .job{background:#fff;border:1px solid #bbb;border-radius:8px;padding:10px;width:340px;box-shadow:0 1px 3px #0002}
 .job.PDFBAR{border-top:5px solid #c47a00}.job.PDFKASSE{border-top:5px solid #1a6fb5}
 .meta{font-size:13px;color:#555;margin-bottom:6px}.meta b{color:#000}
 .job img{width:100%;border:1px solid #ddd;background:#fff}
 .links a{margin-right:10px;font-size:13px}
 pre{background:#fafafa;border:1px solid #ddd;padding:6px;max-height:140px;overflow:auto;font:12px ui-monospace,monospace;white-space:pre}
 .none{padding:30px;color:#777}
</style></head><body>
<h1>Gedruckt (Testumgebung)</h1>
<div class="sub">Alles, was die Javaprinter an die PDF-Warteschlangen geschickt haben. Aktualisiert alle 5 s. Nichts davon wurde auf Papier gedruckt.</div>
<div class="bar">
 <a href="./" class="<?= $filter === '' ? 'on' : '' ?>">Alle (<?= array_sum($counts) ?>)</a>
 <?php foreach ($QUEUES as $q => $label): ?>
  <a href="?queue=<?= $q ?>" class="<?= $filter === $q ? 'on' : '' ?>"><?= $h($label) ?> (<?= $counts[$q] ?>)</a>
 <?php endforeach; ?>
 <a href="?json=1<?= $filter ? '&queue=' . $h($filter) : '' ?>">JSON</a>
 <form method="post" style="display:inline" onsubmit="return confirm('Alle erfassten Ausdrucke löschen?')">
  <input type="hidden" name="clear" value="1"><button type="submit">Alle löschen</button></form>
</div>
<?php if (!$jobs): ?><div class="none">Noch nichts gedruckt.</div><?php endif; ?>
<div class="grid">
<?php foreach ($jobs as $j): ?>
 <div class="job <?= $h($j['queue']) ?>">
  <div class="meta"><b><?= $h($j['time'] ?? $j['name']) ?></b> &middot; <?= $h($j['queue']) ?> &middot; <?= (int)$j['bytes'] ?> Bytes</div>
  <?php if ($j['has_png']): ?><a href="<?= $h($j['url']['pdf']) ?>"><img loading="lazy" src="<?= $h($j['url']['png']) ?>" alt="Vorschau"></a>
  <?php else: ?><div class="meta">Vorschau fehlt (Rendern fehlgeschlagen?)</div><?php endif; ?>
  <div class="links"><a href="<?= $h($j['url']['pdf']) ?>">PDF</a><a href="<?= $h($j['url']['txt']) ?>">Text</a><a href="<?= $h($j['url']['bin']) ?>">Rohdaten</a></div>
  <pre><?= $h(implode("\n", array_slice(explode("\n", $j['text']), 0, 14))) ?></pre>
 </div>
<?php endforeach; ?>
</div>
<?php if ($total > count($jobs)): ?><p class="meta">Zeige <?= count($jobs) ?> von <?= $total ?> &ndash; <a href="?limit=<?= min(500, $limit + 60) ?><?= $filter ? '&queue=' . $h($filter) : '' ?>">mehr</a></p><?php endif; ?>
</body></html>
