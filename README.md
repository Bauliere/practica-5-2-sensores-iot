# 5.2 · Sensores IoT

Control virtual de la máquina de carga mediante inclinación y sacudidas del teléfono. Aplicación independiente de CONTROL y de la práctica 5.1. Amador Ramírez Jesús Gabriel · Soluciones IoT · Víctor Manuel Pinedo Fernández · 2026.

- [GitHub Pages](https://bauliere.github.io/practica-5-2-sensores-iot/)
- [Vercel](https://practica-5-2-sensores-iot-bauliere.vercel.app/)
- [Repositorio](https://github.com/Bauliere/practica-5-2-sensores-iot)
- [Swagger de la API](https://vehiculo-iot.34-225-114-88.sslip.io/docs)

## Probar

**Teléfono.** Abre Pages en Chrome para Android o Safari para iOS. Pulsa **Activar sensores**, acepta los permisos y pulsa **Calibrar** con el teléfono quieto en una posición cómoda. Cuando confirme neutral, mantén **Mantén para mover** y haz el gesto. Suelta el botón para detener. Si giras la pantalla, calibra de nuevo. La interfaz adapta los ejes según la orientación de pantalla.

**Escritorio.** Pulsa **Simular → Usar simulador**. Con el botón enfocado, mantén Espacio y usa las flechas para conducir, Q/E para rotar la brújula o U/J para simular sacudidas. También puedes preparar un gesto en el panel Simular y verlo en la siguiente pulsación. Escape activa **Detener**.

Para servir el frontend estático localmente, ejecuta `py servir.py` en la raíz y abre [localhost](http://127.0.0.1:5500/). Usa Node.js 22 o posterior para ejecutar `npm test`. Bootstrap 5.3.8 se sirve como CSS local. El resto usa módulos ES y APIs del navegador.

## Gestos de la unidad 1

| Entrada | Comando del catálogo | Código |
| --- | --- | ---: |
| Inclinar hacia delante / atrás | `AVANZAR` / `RETROCEDER` | 1 / 2 |
| Inclinar a la izquierda / derecha | `GIRAR_IZQUIERDA` / `GIRAR_DERECHA` | 3 / 4 |
| Sacudida vertical arriba / abajo o botón de caja | `SUBIR_CAJA` / `BAJAR_CAJA` | 5 / 6 |
| Botón Luces / Sonido | `ALTERNAR_LUCES` / `ALTERNAR_SONIDO` | 7 / 8 |
| Neutral, soltar, Escape o Detener | `DETENER` | 9 |
| Rotación relativa izquierda / derecha | Actualiza la brújula. La unidad carece de giro de cabina | — |

La calibración toma como referencia la vertical respecto a la pantalla durante 520 ms. El filtro de inclinación relativa usa una constante de 140 ms. Un movimiento requiere 25° y 360 ms de estabilidad, y se detiene al bajar de 16°. Para armar, vuelve a ±10° durante al menos 220 ms. El rumbo se reconoce a 28° y solo se muestra en la brújula. Si las dos inclinaciones superan su umbral y se llevan menos de 8°, la app se desarma por conflicto. También se desarma si la lectura supera 450 ms de antigüedad.

Las sacudidas usan aceleración lineal en m/s² proyectada al eje vertical del mundo. Requieren una primera fase de 7.2 m/s² y frenado contrario de 3.2 m/s² en 100–300 ms. Hay un bloqueo de 950 ms y pulso local de 500 ms. Si solo llega aceleración con gravedad se muestra en el tablero y se usan los botones para la caja. Las lecturas y la rotación se procesan en el navegador. Consulta las referencias de [orientación](https://developer.mozilla.org/en-US/docs/Web/API/DeviceOrientationEvent) y [movimiento](https://developer.mozilla.org/en-US/docs/Web/API/DeviceMotionEvent).

## AWS y observador WSS

Para la validación escolar con la ESP desconectada, practica los ocho movimientos en Local y valida DETENER por AWS. Para usar el carrito en vivo, conecta la ESP de la unidad 1. AWS exige que esté en línea para aceptar cualquier otro movimiento. La página habilita **Mantén para mover** en AWS con un teléfono calibrado, un canal de comprador vigente y ninguna reserva de invitado activa.

Para observar la prueba, abre [CONTROL → Monitoreo](https://bauliere.github.io/vehiculo_Iot/) en otra pantalla, entra como comprador y selecciona la unidad 1. Abre esta práctica en el teléfono, inicia otra sesión con la misma cuenta y elige **AWS**. Desde neutral, mantén **Mantén para mover** e inclina el teléfono. El historial de CONTROL recibe los movimientos que AWS acepta. Si la ESP se desconecta o WSS se pierde, el control se desarma y requiere habilitación manual.

GitHub Pages y la URL estable de Vercel se usan como orígenes de REST y WSS. Los dominios de vistas previas de Vercel requieren su propia autorización.

| Operación | Contrato |
| --- | --- |
| Diagnóstico | `GET /health`, `GET /health/rds` |
| Sesión | `POST /plataforma/sesion` con `correo` y `clave`. Devuelve token y vencimiento. `DELETE /plataforma/sesion` revoca la sesión |
| Unidad y catálogo | `GET /vehiculos/1`, `GET /vehiculos/1/comandos`. Usa el Bearer de una cuenta autorizada |
| Movimiento | `POST /vehiculos/1/movimientos` con Bearer, `X-IoT-Channel` y `{"id_comando": 9, "origen": "API"}` para DETENER. La aplicación obtiene el ID del catálogo |
| Evento | `wss://vehiculo-iot.34-225-114-88.sslip.io/ws/vehiculos/1`, subprotocolos `iot.v1, auth.<token>`. La conexión inicial emite `estado_inicial` y `canal_control`. El movimiento emite `movimiento_individual` |

Para probar DETENER en AWS, abre **Conexión**, inicia sesión como comprador de la unidad 1 y elige **AWS → Detener**. Comprueba **HTTP 200** y **Detener · coincide**. Para Postman, crea una solicitud WebSocket a la URL anterior, añade `Origin: https://bauliere.github.io` y `Sec-WebSocket-Protocol: iot.v1, auth.<token>`. Obtén un token temporal de comprador con el POST de sesión. Conecta antes de pulsar Detener y compara hora, tipo, unidad, ID y código. El evento confirma el registro del servidor. El servidor puede responder 401 por sesión vencida, 403 por permisos, 409 por falta de dispositivo o por otra pestaña con el mando, 422 por JSON inválido o 503 por indisponibilidad.

## Código y verificación

- `sensor-manager.js` gestiona permisos, eventos y marcas de tiempo. `orientation-engine.js` y `shake-engine.js` calculan gestos sin DOM ni red.
- `command-controller.js` arbitra la habilitación, el filtrado temporal y la parada. `api-client.js`, `ws-client.js` y `catalog.js` implementan los contratos. `ui.js` dibuja el tablero y separa solicitud, HTTP y WSS.
- Las pruebas unitarias usan muestras sintéticas para calibración, cruce 359°/0°, pantalla, ruido, frenado, datos inválidos y STOP concurrente. El tablero se comprobó en Chromium en escritorio y en móvil emulado, en vertical y horizontal. Queda por registrar el modelo y navegador del teléfono real, verificar signos y sensibilidad en reposo y durante el uso, y probar los permisos en él.
- La aplicación mantiene la sesión en memoria y separa el registro local del servidor. Al perder datos, foco o habilitación se desarma. Una orden abortada desde el navegador puede haber llegado al servidor. Una reconexión exige seleccionar AWS de nuevo.
- Para integrar en CONTROL, conecta ambos motores al adaptador de comandos existente. Da el control a una sola fuente entre joystick, cámara y sensores. Solicita STOP al cambiar de fuente y exige un nuevo armado desde neutral. El control físico requerirá watchdog y temporización independientes en el dispositivo.
