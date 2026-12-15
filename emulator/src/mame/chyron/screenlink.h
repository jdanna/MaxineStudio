// license:BSD-3-Clause
// copyright-holders:Joey D'Anna
/***************************************************************************

    Sends the operator's two screens to MAXINE! Studio, which shows them in
    its MAXINE! tab when the emulator runs without a window of its own. A
    screen goes only when its picture changes. If the app is behind, a newer
    picture replaces the one waiting, so the last one always arrives and the
    machine never waits.

***************************************************************************/

#ifndef MAME_CHYRON_SCREENLINK_H
#define MAME_CHYRON_SCREENLINK_H

#pragma once

#include <atomic>
#include <condition_variable>
#include <cstdint>
#include <mutex>
#include <thread>
#include <vector>

class bitmap_rgb32;

class screen_link
{
public:
	enum screen : uint8_t { PROMPTS, SECOND, SCREENS, STATUS = SCREENS };

	// What the panel shows, and whether the host's pointer gives way to the firmware's
	struct status
	{
		int8_t shift = -1; // 0-2 for CHAR, PAGE and ROW, or -1
		uint8_t pointer_mode = 0;
		uint8_t second_screen = 0;
		uint8_t pointer_hidden = 0;
		bool operator==(status const &) const = default;
	};

	// Comes before each picture, which is bytes of R, G, B, 255. Little-endian. A change of status alone
	// has no picture.
	struct header
	{
		char magic[4] = { 'M', 'X', 'S', 'C' };
		uint16_t version = 1;
		uint16_t header_bytes = sizeof(header);
		uint32_t pixel_bytes = 0;
		uint16_t width = 0;
		uint16_t height = 0;
		uint8_t screen = STATUS;
		status state;
		uint8_t reserved[3] = {};
	};

	explicit screen_link(int port);
	~screen_link();

	// Takes the part of the bitmap starting at left, top
	void submit(screen which, bitmap_rgb32 const &bitmap, int left, int top, int width, int height);
	void submit(status const &state);

	// The app has gone away
	bool failed() const { return m_failed; }

private:
	struct picture
	{
		std::vector<uint32_t> last;    // what was submitted, which only the machine's thread touches
		std::vector<uint32_t> waiting; // under the lock
		std::vector<uint32_t> sending; // what the sending thread has
		int width = 0, height = 0;
		bool ready = false;
	};

	bool idle() const { return !m_status_ready && !m_pictures[PROMPTS].ready && !m_pictures[SECOND].ready; }
	void send(int port);

	picture m_pictures[SCREENS];
	std::vector<uint32_t> m_converted;
	status m_status;
	bool m_status_ready = true; // the first one always goes
	bool m_closing = false;
	std::atomic<bool> m_failed{false};
	std::mutex m_mutex;
	std::condition_variable m_changed;
	std::thread m_thread;
};

static_assert(sizeof(screen_link::header) == 24);

#endif // MAME_CHYRON_SCREENLINK_H
