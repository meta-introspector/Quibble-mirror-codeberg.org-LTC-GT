# Quibble

Quibble est une application de messagerie libre et pair à pair (peer-to-peer) :
texte, fichiers et appels audio/vidéo sans aucun serveur central qui conserve
vos données. Elle repose sur Hyperswarm, Autobase, Corestore et WebRTC.

## Fonctionnement

- Les **salons** sont des journaux append-only multi-écrivains (Autobase)
  répliqués directement entre pairs, sans aucune base de données au milieu.
- L'**identité** est une paire de clés Ed25519 dérivée d'une phrase de
  récupération de 24 mots, si bien que la même identité peut passer d'un
  appareil à l'autre.
- Les **appels** connectent les pairs directement via WebRTC, en utilisant
  STUN/TURN uniquement pour faire passer le flux multimédia à travers les
  pare-feux et le NAT.

## Pour aller plus loin

```{toctree}
:maxdepth: 2

lib
server
stun-turn
```
