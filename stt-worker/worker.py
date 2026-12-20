"""modu Assist Bridge — 음성인식(Whisper) 작업자.

브리지(node)가 이 프로그램을 띄워 두고, 한 줄짜리 JSON 으로 주고받는다.
  요청: {"id": 1, "pcm": "<base64, 16kHz s16le mono>", "lang": "ko", "hint": "파세오"}
  응답: {"id": 1, "ok": true, "text": "...", "ms": 280, "model": "...", "device": "cuda"}
첫 줄로 {"ready": true, "model": ..., "device": ..., "compute": ...} 를 보낸다.

범용 원칙: 특정 그래픽카드를 가정하지 않는다.
  - device=auto  : CUDA(엔비디아)가 쓸 수 있으면 cuda, 아니면 cpu
  - model=auto   : cuda 면 large-v3-turbo, cpu 면 코어 수에 맞춰 small / base
  - compute=auto : cuda 면 float16, cpu 면 int8
  - cuda 로 띄우다 실패하면(드라이버·DLL 없음) 자동으로 cpu 로 다시 띄운다.
설정은 명령줄 인자로 받는다: --model --device --compute --threads
"""
import argparse, base64, json, os, sys, time

# 윈도우: pip 로 깐 nvidia cuBLAS/cuDNN DLL 을 찾게 한다. 맥·리눅스에서는 아무 일도 안 한다.
if sys.platform == "win32":
    import site
    for sp in site.getsitepackages():
        for sub in ("nvidia/cublas/bin", "nvidia/cudnn/bin"):
            p = os.path.join(sp, sub)
            if os.path.isdir(p):
                os.add_dll_directory(p)
                os.environ["PATH"] = p + os.pathsep + os.environ.get("PATH", "")

import numpy as np
from faster_whisper import WhisperModel


def out(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def cuda_available():
    try:
        import ctranslate2
        return ctranslate2.get_cuda_device_count() > 0
    except Exception:
        return False


def pick(args):
    device = args.device
    if device == "auto":
        device = "cuda" if cuda_available() else "cpu"
    compute = args.compute
    if compute == "auto":
        compute = "float16" if device == "cuda" else "int8"
    model = args.model
    if model == "auto":
        if device == "cuda":
            model = "large-v3-turbo"
        else:
            # CPU 는 큰 모델이 느리다(turbo 도 문장당 6초). 코어가 넉넉하면 small, 아니면 base.
            model = "small" if (os.cpu_count() or 2) >= 8 else "base"
    return model, device, compute


def load(args):
    model, device, compute = pick(args)
    threads = args.threads or 0
    try:
        m = WhisperModel(model, device=device, compute_type=compute, cpu_threads=threads)
        # 한 번 돌려서 실제로 되는지 확인 (CUDA DLL 문제는 여기서 터진다)
        list(m.transcribe(np.zeros(16000, np.float32), language="ko")[0])
        return m, model, device, compute
    except Exception as e:
        if device != "cuda" or args.device == "cuda":
            raise
        sys.stderr.write(f"cuda 실패, cpu 로 다시 시도: {e}\n")
        args.device, args.compute = "cpu", "auto"
        return load(args)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", default="auto")
    ap.add_argument("--device", default="auto")
    ap.add_argument("--compute", default="auto")
    ap.add_argument("--threads", type=int, default=0)
    args = ap.parse_args()

    t0 = time.time()
    try:
        m, model, device, compute = load(args)
    except Exception as e:
        out({"ready": False, "error": str(e)})
        return
    out({"ready": True, "model": model, "device": device, "compute": compute,
         "loadMs": int((time.time() - t0) * 1000)})

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        req = {}
        try:
            req = json.loads(line)
            pcm = np.frombuffer(base64.b64decode(req["pcm"]), np.int16).astype(np.float32) / 32768
            t = time.time()
            segs, info = m.transcribe(
                pcm,
                language=req.get("lang") or None,
                beam_size=1,
                initial_prompt=req.get("hint") or None,
                vad_filter=True,
            )
            text = "".join(s.text for s in segs).strip()
            out({"id": req.get("id"), "ok": True, "text": text,
                 "ms": int((time.time() - t) * 1000),
                 "audioSec": round(len(pcm) / 16000, 2),
                 "lang": info.language, "model": model, "device": device})
        except Exception as e:
            out({"id": req.get("id"), "ok": False, "error": str(e)})


if __name__ == "__main__":
    main()
