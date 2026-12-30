/* The few functions of libopus that the client calls, over two shared buffers. */
#include "opus.h"

#define MAX_PACKET 3828
#define MAX_SAMPLES (5760 * 2) /* 120 ms, two channels */

static unsigned char packet[MAX_PACKET];
static opus_int16 pcm[MAX_SAMPLES];

unsigned char *ots3_packet(void) { return packet; }
opus_int16 *ots3_pcm(void) { return pcm; }

OpusEncoder *ots3_encoder(int rate, int channels, int application) {
  int error;
  OpusEncoder *st = opus_encoder_create(rate, channels, application, &error);
  return error == OPUS_OK ? st : 0;
}
int ots3_encode(OpusEncoder *st, int frame, int max) { return opus_encode(st, pcm, frame, packet, max); }
int ots3_encoder_ctl(OpusEncoder *st, int request, int value) { return opus_encoder_ctl(st, request, value); }
void ots3_encoder_free(OpusEncoder *st) { opus_encoder_destroy(st); }

OpusDecoder *ots3_decoder(int rate, int channels) {
  int error;
  OpusDecoder *st = opus_decoder_create(rate, channels, &error);
  return error == OPUS_OK ? st : 0;
}
/* Without bytes: conceal `frame` samples. With fec: the frame before this packet, from this packet. */
int ots3_decode(OpusDecoder *st, int bytes, int frame, int fec) {
  return opus_decode(st, bytes > 0 ? packet : 0, bytes, pcm, frame, fec);
}
int ots3_decoder_ctl(OpusDecoder *st, int request, int value) { return opus_decoder_ctl(st, request, value); }
void ots3_decoder_free(OpusDecoder *st) { opus_decoder_destroy(st); }
int ots3_has_fec(int bytes) { return opus_packet_has_lbrr(packet, bytes); }
