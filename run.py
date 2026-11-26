import os
import sys
import webbrowser
import threading
import time
import uvicorn
import logging

# Silence all external loggers so CMD stays completely clean
logging.getLogger("uvicorn").setLevel(logging.CRITICAL)
logging.getLogger("uvicorn.access").setLevel(logging.CRITICAL)
logging.getLogger("uvicorn.error").setLevel(logging.CRITICAL)
logging.getLogger("fastapi").setLevel(logging.CRITICAL)

def open_browser():
    time.sleep(1.2)
    webbrowser.open("http://127.0.0.1:8000")

if __name__ == "__main__":
    os.system("cls" if os.name == "nt" else "clear")
    print("======================================================================")
    print("          Oracle Cloud Infrastructure (OCI) Network Visualizer        ")
    print("======================================================================")
    print()
    print(" [OK] Tool started successfully!")
    print(" [OK] Running at: http://127.0.0.1:8000")
    print()
    print(" Press Ctrl+C in this window to stop the tool.")
    print("======================================================================")
    print()

    # Launch browser automatically
    threading.Thread(target=open_browser, daemon=True).start()

    try:
        # Run uvicorn completely silent without access logs
        uvicorn.run(
            "backend.app:app",
            host="127.0.0.1",
            port=8000,
            reload=False,
            log_level="critical",
            access_log=False
        )
    except KeyboardInterrupt:
        print("\n[*] Stopping server... Done.")
        sys.exit(0)
