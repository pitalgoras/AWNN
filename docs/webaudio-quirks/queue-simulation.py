"""Chromium's queue between a microphone and Web Audio, rule by rule.

Follows webaudio_media_stream_audio_sink.cc (read in December 2026). Shows how long a
sound waits in it, what a stall of the audio engine adds, and what a new connection
gives. See README.md. Run: python3 queue-simulation.py
"""
import math, random
SR=48000; BATCH=256                      # output callback: 5.33 ms, base latency reported by the A14
def run(block_ms, stall_ms, seed, rebuilt=False, T=4.0):
    rnd=random.Random(seed); B=int(SR*block_ms/1000)
    cap=6*math.ceil(BATCH/B)*B            # kMaxNumberOfBatchReads * max_batch_read_count * block
    phase=rnd.random()*B; phase2=rnd.random()*BATCH
    stall0=1.0*SR; stall1=stall0+stall_ms*SR/1000
    ev=[]; t=phase
    while t<T*SR: ev.append((t,0)); t+=B
    t=phase2
    while t<T*SR:
        if not(stall0<=t<stall1): ev.append((t,1))
        t+=BATCH
    ev.sort(); fifo=[]; frames=0; enabled=False; conv=[]; start=(2.0*SR if rebuilt else 0); out=None; drops=0
    ctx=0
    for t,k in ev:
        if k==1: ctx+=BATCH
        if t<start: continue
        if k==0:
            if not enabled: continue
            if frames+B<=cap: fifo.append(t-B); frames+=B   # block captured from t-B on, delivered at t
            else: drops+=1                                   # full: the NEW sound is dropped
        else:
            enabled=True; need=BATCH
            while need>0:
                if not conv or conv[0][1]==B:
                    if conv: conv.pop(0)
                    if frames>=B: conv.append([fifo.pop(0),0]); frames-=B
                    else: conv.append([None,0])              # empty: a whole block of silence
                cap_t,used=conv[0]; n=min(need,B-used)
                if cap_t is not None: out=(t+(BATCH-need))-(cap_t+used)   # how old the sound is when used
                conv[0][1]+=n; need-=n
    return out/SR*1000, drops, cap/SR*1000
print('block  room  | delay without a stall | after a stall of 100 ms | 200 ms      | 500 ms      | connection rebuilt after it')
for b in (10,20,40):
    cols=[]
    for s,reb in ((0,0),(100,0),(200,0),(500,0),(500,1)):
        v=[run(b,s,i,reb)[0] for i in range(300)]; cols.append(f'{min(v):5.0f}-{max(v):3.0f} ms')
    print(f'{b:3d} ms {run(b,0,1)[2]:4.0f} ms |    '+'   |   '.join(cols))
# does it drain by itself?
print('40 ms block, 200 ms stall: 2 s later', round(run(40,200,5,T=3)[0]),'ms; 60 s later',round(run(40,200,5,T=61)[0]),'ms')
# is the added delay the length of the stall?
for s in (50,100,150,180,200,300):
    d=[run(40,s,i)[0]-run(40,0,i)[0] for i in range(300)]; print(f'stall {s} ms adds {min(d):.0f} to {max(d):.0f} ms',end='; ')
print()
