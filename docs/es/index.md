# Quibble

Quibble es una aplicación de chat libre y entre pares (peer-to-peer): texto,
archivos y llamadas de voz/vídeo sin ningún servidor central que guarde tus
datos. Está construida sobre Hyperswarm, Autobase, Corestore y WebRTC.

## Cómo funciona

- Las **salas** son registros append-only con múltiples escritores (Autobase)
  que se replican directamente entre pares, sin ninguna base de datos en medio.
- La **identidad** es un par de claves Ed25519 derivado de una frase semilla de
  24 palabras, de modo que la misma identidad puede moverse entre dispositivos.
- Las **llamadas** conectan a los pares directamente mediante WebRTC, usando
  STUN/TURN solo para que el contenido multimedia atraviese cortafuegos y NAT.

## Por dónde seguir

```{toctree}
:maxdepth: 2

lib
server
stun-turn
```
