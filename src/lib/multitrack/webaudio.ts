/**
 * Web Audio buffer player emulating the behavior of an HTML5 Audio element.
 */
class WebAudioPlayer {
  private audioContext: AudioContext
  private gainNode: GainNode
  /** Silences the clip outside its cues. Never disconnected: see `muted`. */
  private muteNode: GainNode
  private bufferNode: AudioBufferSourceNode | null = null
  /** Replaced by a later start, but still sounding until then. */
  private leaving = new Set<AudioBufferSourceNode>()
  private listeners: Map<string, Set<() => void>> = new Map()
  private autoplay = false
  private playStartTime = 0
  private playedDuration = 0
  private _src = ''
  private _duration = 0
  private _muted = false
  private _playbackRate = 1
  private buffer: AudioBuffer | null = null
  public paused = true
  public crossOrigin: string | null = null
  private _anchoredFrame = 0 // Frame offset from UserTime 0 at recording
  private _headLength = 1.0 // Head length in seconds (default 1s)
  private _id: string = Math.random().toString(36).substr(2, 6) // Unique ID for debugging

  constructor(audioContext: AudioContext | null = null, options?: { anchoredFrame?: number; headLength?: number }) {
    if (audioContext) {
      console.log('WebAudioPlayer constructor: using provided audioContext', audioContext.state);
    }
    this.audioContext = audioContext || new AudioContext();
    console.log('WebAudioPlayer constructor: audioContext ready');

    this.gainNode = this.audioContext.createGain()
    this.muteNode = this.audioContext.createGain()
    this.gainNode.connect(this.muteNode)
    this.muteNode.connect(this.audioContext.destination)

    if (options?.anchoredFrame !== undefined) {
      this._anchoredFrame = options.anchoredFrame;
      console.log('WebAudioPlayer: anchoredFrame set to', this._anchoredFrame);
    }
    if (options?.headLength !== undefined) {
      this._headLength = options.headLength;
      console.log('WebAudioPlayer: headLength set to', this._headLength);
    }
  }

  addEventListener(event: string, listener: () => void, options?: { once?: boolean }) {
    if (!this.listeners.has(event)) {
      this.listeners.set(event, new Set())
    }
    this.listeners.get(event)?.add(listener)

    if (options?.once) {
      const onOnce = () => {
        this.removeEventListener(event, onOnce)
        this.removeEventListener(event, listener)
      }
      this.addEventListener(event, onOnce)
    }
  }

  removeEventListener(event: string, listener: () => void) {
    if (this.listeners.has(event)) {
      this.listeners.get(event)?.delete(listener)
    }
  }

  private emitEvent(event: string) {
    this.listeners.get(event)?.forEach((listener) => listener())
  }

  get src() {
    return this._src
  }

  set src(value: string) {
    this._src = value

    if (!value) {
      this.buffer = null
      this._duration = 0
      this.emitEvent('emptied')
      return
    }

    fetch(value)
      .then((response) => response.arrayBuffer())
      .then((arrayBuffer) => {
        if (this.src !== value) return null
        return this.audioContext.decodeAudioData(arrayBuffer.slice(0))
      })
      .then((audioBuffer) => {
        if (this.src !== value || !audioBuffer) return null

        this.buffer = audioBuffer
        this._duration = audioBuffer.duration

        this.emitEvent('loadedmetadata')
        this.emitEvent('canplay')

        if (this.autoplay) {
          this.play()
        }
      })
  }

  setBuffer(audioBuffer: AudioBuffer) {
    this.buffer = audioBuffer
    this._duration = audioBuffer.duration
    this.emitEvent('loadedmetadata')
    this.emitEvent('canplay')
    if (this.autoplay) {
      this.play()
    }
  }

  loadBuffer(url: string, audioBuffer: AudioBuffer) {
    this._src = url
    this.setBuffer(audioBuffer)
  }

  getChannelData() {
    const channelData = this.buffer?.getChannelData(0)
    return channelData ? [new Float32Array(channelData)] : undefined
  }

  async play() {
    return this.playAt(this.audioContext.currentTime)
  }

  private _loop = false

  get loop() {
    return this._loop
  }

  set loop(value: boolean) {
    this._loop = value
    if (this.bufferNode) {
      this.bufferNode.loop = value
    }
  }

async playAt(startTime: number) {
    if (!this.paused) return
    this.paused = false

    this.bufferNode?.disconnect()
    this.bufferNode = this.audioContext.createBufferSource()
    this.bufferNode.buffer = this.buffer
    this.bufferNode.playbackRate.value = this._playbackRate
    this.bufferNode.loop = this._loop
    this.bufferNode.connect(this.gainNode)

    const duration = this.buffer?.duration || 0
    // Play entire buffer from start, advance with playedDuration for seeking
    const offset = Math.max(0, Math.min(this.playedDuration, duration - 0.001))

    try {
      if (this.buffer) {
        if (offset < duration && offset >= 0) {
          this.bufferNode.start(startTime, offset)
        } else {
          // If we are at or past the end, don't start the buffer but emit ended
          setTimeout(() => this.emitEvent('ended'), 0)
        }
      } else if (this._src) {
        console.warn('WebAudioPlayer: No buffer to play', { src: this._src })
      }
    } catch (e) {
      console.error('WebAudioPlayer: Error starting bufferNode', e)
    }

    this.playStartTime = startTime
    this.emitEvent('play')
  }

  /**
   * Replaces what is playing at `change` (AudioContext time; until then it goes on, so
   * there is no gap): sounds from `when` at `offset` s into the clip, or not at all if
   * `offset` is null.
   */
  restart(change: number, when: number, offset: number | null) {
    const at = Math.max(change, this.audioContext.currentTime)
    const old = this.bufferNode
    this.bufferNode = null
    if (old) {
      try {
        old.stop(at)
        this.leaving.add(old)
        old.onended = () => { this.leaving.delete(old); old.disconnect() }
      } catch { /* never started */ }
    }
    this.paused = offset === null
    this.playStartTime = when
    if (offset === null || !this.buffer) return
    this.playedDuration = offset
    const node = this.audioContext.createBufferSource()
    node.buffer = this.buffer
    node.playbackRate.value = this._playbackRate
    node.connect(this.gainNode)
    node.start(when, offset)
    this.bufferNode = node
  }

  pause() {
    this.leaving.forEach((node) => { try { node.stop() } catch { /* ended */ } })
    if (this.paused) return
    this.paused = true

    try {
      this.bufferNode?.stop()
    } catch {
      // Ignore stop errors
    }
    this.playedDuration += (this.audioContext.currentTime - this.playStartTime) * this._playbackRate
    this.emitEvent('pause')
  }

  async setSinkId(deviceId: string) {
    const ac = this.audioContext as AudioContext & { setSinkId: (id: string) => Promise<void> }
    return ac.setSinkId(deviceId)
  }

  get playbackRate() {
    return this._playbackRate
  }
  set playbackRate(value) {
    if (!this.paused) {
      this.playedDuration += (this.audioContext.currentTime - this.playStartTime) * this._playbackRate
      this.playStartTime = this.audioContext.currentTime
    }
    this._playbackRate = value
    if (this.bufferNode) {
      this.bufferNode.playbackRate.value = value
    }
  }

  get currentTime() {
    const time = this.paused ? this.playedDuration : this.playedDuration + (this.audioContext.currentTime - this.playStartTime) * this._playbackRate
    return Math.max(0, time)
  }
  set currentTime(value) {
    this.emitEvent('seeking')

    if (this.paused) {
      this.playedDuration = value
    } else {
      this.pause()
      this.playedDuration = value
      this.play()
    }

    this.emitEvent('timeupdate')
  }

  get duration() {
    return this._duration
  }
  set duration(value: number) {
    this._duration = value
  }

  get volume() {
    return this.gainNode.gain.value
  }
  set volume(value) {
    this.gainNode.gain.value = value
    this.emitEvent('volumechange')
  }

  get muted() {
    return this._muted
  }
  set muted(value: boolean) {
    if (this._muted === value) return
    this._muted = value

    // Silenced, never disconnected: Chromium does not advance a source whose way to the output is cut,
    // so a clip unmuted when the playhead (what is heard, output latency later) reached it went on from
    // where it stood, late by that time, until the next jump (devhistory §AP).
    // (Past: gainNode.disconnect() / connect(destination).)
    this.muteNode.gain.value = this._muted ? 0 : 1
  }

  destroy() {
    this.pause()
    this.gainNode.disconnect()
    this.muteNode.disconnect()
    this.bufferNode?.disconnect()
    this.listeners.clear()
  }
}

export default WebAudioPlayer