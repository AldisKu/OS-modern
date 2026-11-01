# TODO (später): Link-Watch-Test für Terminal-2 (WLAN-Power-Save-Verdacht)

## Ziel
Prüfen, ob Terminal-2 (192.168.0.115, Akkubetrieb) periodisch den WLAN-Link
verliert (Verdacht: Power-Save / PSM bzw. AP-Idle-Timeout). Terminal-1 steht
auf der Ladestation (Dauerstrom) und zeigt das Problem NICHT -> Kontrollfall.

## Fehlerbild (aus Broker-Log, 03.10. 12:31)
- T+0s   TX 05 01 (gecachtes Socket, KEIN vorheriger TCP-Check)
- +4s    kein ACK -> SUSPECT (Response timeout)
- +9s    TCP-Reconnect "Connect timeout 192.168.0.115:20011" -> OFFLINE
- ~+61s  Terminal wieder wach -> antwortet -> READY
- Offline-Lücke ~1 Minute, nur in Idle-Phasen, nie während Transaktion.

## Test (steht bereit: broker/zvt/probe-link-watch.mjs)
Standalone, läuft OHNE Broker. Pollt alle 5s und loggt die Antwort.
- Mode A (SAFE, Standard): reiner TCP-Connect-Test, kein ZVT -> stört laufende
  Zahlung nicht. Zeigt genau, wann Link weg ist und wann er zurückkommt.
- Mode B (--zvt): echtes 05 01 auf EIGENER Session -> aussagekräftiger, aber
  zweite ZVT-Session parallel zum Broker -> nur ohne Zahlbetrieb, kurz halten.

## Ausführen (PRODUKTION: vorher fragen!)
    scp broker/zvt/probe-link-watch.mjs ubuntu@192.168.0.33:/tmp/
    ssh ubuntu@192.168.0.33 'node /tmp/probe-link-watch.mjs'          # Mode A
    ssh ubuntu@192.168.0.33 'node /tmp/probe-link-watch.mjs --zvt'    # Mode B
Dauer: 2-3 Min bis ein Offline-Fenster auftaucht, dann Ctrl-C.

## Auswertung
- Regelmäßige/periodische TIMEOUT-Fenster -> Power-Save / AP-Idle-Timeout.
- Zufällig/selten -> eher Empfang/Signalstärke.
- Terminal-1 (Dock) als Vergleich mitlaufen lassen: sollte KEINE Fenster zeigen.

## Danach mögliche Fixes (zu entscheiden)
- Terminalseitig: WLAN-Power-Save aus (A960-Menü, falls möglich).
- APseitig: U-APSD/PSM aus, Client-Idle-Timeout hoch, Band-Steering aus.
- Brokerseitig (nur Symptom): TCP-Keepalive-Intervall kürzen (10-15s) oder
  vor dem Poll aktiv TCP prüfen statt gecachtes Socket blind wiederverwenden.
