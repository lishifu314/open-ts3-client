// JNI entry that runs Node.js (nodejs-mobile libnode.so) on a Java thread.
// node::Start() can run only once per process and blocks until Node exits.
// Node's stdout/stderr go to logcat (tag OTS3-NODE) and to $HOME/node-log.txt,
// which the app shows when Node stops during startup.

#include <jni.h>
#include <android/log.h>
#include <fcntl.h>
#include <pthread.h>
#include <unistd.h>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>

#include "node.h"

namespace {

const char* kTag = "OTS3-NODE";
const off_t kLogLimit = 512 * 1024;  // start the file over past this size
int g_pipe_out[2];
int g_pipe_err[2];
int g_log_fd = -1;
off_t g_log_size = 0;
pthread_mutex_t g_log_lock = PTHREAD_MUTEX_INITIALIZER;

void appendLog(const char* data, size_t len) {
    if (g_log_fd < 0) return;
    pthread_mutex_lock(&g_log_lock);
    if (g_log_size + static_cast<off_t>(len) > kLogLimit) {
        if (ftruncate(g_log_fd, 0) == 0) lseek(g_log_fd, 0, SEEK_SET);
        g_log_size = 0;
    }
    while (len > 0) {
        const ssize_t w = write(g_log_fd, data, len);
        if (w <= 0) break;
        data += w;
        len -= static_cast<size_t>(w);
        g_log_size += w;
    }
    pthread_mutex_unlock(&g_log_lock);
}

void* pump(void* arg) {
    const int fd = *static_cast<int*>(arg);
    const int priority = (fd == g_pipe_err[0]) ? ANDROID_LOG_WARN : ANDROID_LOG_INFO;
    char buf[2048];
    ssize_t n;
    while ((n = read(fd, buf, sizeof(buf) - 1)) > 0) {
        appendLog(buf, static_cast<size_t>(n));
        if (buf[n - 1] == '\n') --n;  // logcat adds its own newline
        buf[n] = '\0';
        __android_log_write(priority, kTag, buf);
    }
    return nullptr;
}

void redirectStdio(const std::string& home) {
    const std::string logPath = home + "/node-log.txt";
    g_log_fd = open(logPath.c_str(), O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0600);
    setvbuf(stdout, nullptr, _IONBF, 0);
    setvbuf(stderr, nullptr, _IONBF, 0);
    if (pipe(g_pipe_out) == 0) dup2(g_pipe_out[1], STDOUT_FILENO);
    if (pipe(g_pipe_err) == 0) dup2(g_pipe_err[1], STDERR_FILENO);
    pthread_t t1, t2;
    if (pthread_create(&t1, nullptr, pump, &g_pipe_out[0]) == 0) pthread_detach(t1);
    if (pthread_create(&t2, nullptr, pump, &g_pipe_err[0]) == 0) pthread_detach(t2);
}

std::string toString(JNIEnv* env, jstring s) {
    if (!s) return std::string();
    const char* chars = env->GetStringUTFChars(s, nullptr);
    std::string out(chars ? chars : "");
    if (chars) env->ReleaseStringUTFChars(s, chars);
    return out;
}

}  // namespace

extern "C" JNIEXPORT jint JNICALL
Java_com_opents3_client_NodeRuntime_startNode(JNIEnv* env, jclass, jobjectArray jargs, jstring jhome) {
    const std::string home = toString(env, jhome);
    setenv("HOME", home.c_str(), 1);
    setenv("TMPDIR", home.c_str(), 1);
    setenv("NODE_ENV", "production", 1);
    redirectStdio(home);

    // libuv needs every argv string in one contiguous block of memory.
    const jsize argc = env->GetArrayLength(jargs);
    std::vector<std::string> args;
    size_t total = 0;
    for (jsize i = 0; i < argc; ++i) {
        auto item = static_cast<jstring>(env->GetObjectArrayElement(jargs, i));
        args.push_back(toString(env, item));
        env->DeleteLocalRef(item);
        total += args.back().size() + 1;
    }
    char* block = static_cast<char*>(calloc(total, 1));
    std::vector<char*> argv(argc);
    char* cursor = block;
    for (jsize i = 0; i < argc; ++i) {
        memcpy(cursor, args[i].c_str(), args[i].size() + 1);
        argv[i] = cursor;
        cursor += args[i].size() + 1;
    }

    __android_log_print(ANDROID_LOG_INFO, kTag, "starting node with %d args, HOME=%s", static_cast<int>(argc), home.c_str());
    const int code = node::Start(static_cast<int>(argc), argv.data());
    __android_log_print(ANDROID_LOG_WARN, kTag, "node exited with code %d", code);
    usleep(300 * 1000);  // let the pump threads copy Node's last lines into node-log.txt
    return code;
}
