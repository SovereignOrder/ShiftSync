"use strict";
const form = document.getElementById("calendarForm");
const shiftFields = document.getElementById("shiftFields");
const addShiftButton = document.getElementById("addShift");
const clearAllButton = document.getElementById("clearAll");
const eventTitle = document.getElementById("eventTitle");
const scheduleImage = document.getElementById("scheduleImage");
const clearImageButton = document.getElementById("clearImage");
const submitButton = form.querySelector("button[type='submit']");
const submitLabel = submitButton.textContent;

const log = document.getElementById("formSubmitted");
const photoStatus = document.createElement("p");
photoStatus.setAttribute("role", "status");
scheduleImage.parentElement.appendChild(photoStatus);

const weekdays = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const timeRangePattern = String.raw`\b(?<startTime>(?:1[0-2]|0?[1-9]):[0-5]\d\s*[AP]M)\s*[-–—−]\s*(?<endTime>(?:1[0-2]|0?[1-9]):[0-5]\d\s*[AP]M)`;

let activeImageImport = null;

function queueScheduleImages() {
    const images = Array.from(scheduleImage.files);
    if (images.length === 0) {
        return;
    }
    if (activeImageImport) {
        activeImageImport.images.push(...images);
        return;
    }

    activeImageImport = { images, worker: null };
    log.textContent = "";
    photoStatus.textContent = "Reading schedule photos…";
    submitButton.disabled = true;
    submitButton.textContent = "Reading photos…";
    readScheduleImages(activeImageImport);
}

async function readScheduleImages(imageImport) {
    let addedShifts = 0;
    let foundShifts = false;
    let failedPhotos = 0;

    try {
        const worker = await new Promise((resolve, reject) => {
            // Tesseract 5 can report startup errors through its callback alone.
            Tesseract.createWorker("eng", Tesseract.OEM.LSTM_ONLY, { errorHandler: reject })
                .then(resolve, reject);
        });
        imageImport.worker = worker;
        if (activeImageImport !== imageImport) {
            return;
        }

        while (activeImageImport === imageImport && imageImport.images.length > 0) {
            const image = imageImport.images.shift(); //shift removes and returns the 1st item
            try {
                const { data: { text } } = await worker.recognize(image, {}, { text: true });
                if (activeImageImport !== imageImport) {
                    return;
                }

                const shifts = parseImageText(text);
                if (shifts.length === 0) {
                    failedPhotos += 1;
                    continue;
                }

                foundShifts = true;
                addedShifts += populateShiftRows(shifts);
            } catch (error) {
                failedPhotos += 1;
                console.error("Could not read a schedule photo", error);
            }
        }

        if (activeImageImport === imageImport) {
            const messages = [];
            if (addedShifts > 0) {
                messages.push(`Added ${addedShifts} ${addedShifts === 1 ? "shift" : "shifts"}.`);
            } else if (foundShifts) {
                messages.push("These shifts are already in the form.");
            }
            if (failedPhotos > 0) {
                const photoLabel = failedPhotos === 1 ? "photo" : "photos";
                messages.push(`Could not import ${failedPhotos} ${photoLabel}. Check that each photo shows the schedule date and shift times.`);
            }
            photoStatus.textContent = messages.join(" ");
        }
    } catch (error) {
        if (activeImageImport === imageImport) {
            photoStatus.textContent = "Could not start the photo reader. Try again or enter shifts manually.";
        }
        console.error("Could not start the photo reader", error);
    } finally {
        finishImageImport(imageImport);
    }

}

function finishImageImport(imageImport) {
    if (activeImageImport === imageImport) {
        activeImageImport = null;
        submitButton.disabled = false;
        submitButton.textContent = submitLabel;
        log.textContent = "";
    }

    const worker = imageImport.worker;
    imageImport.worker = null;
    if (worker) {
        worker.terminate().catch(error => console.error("Could not close the photo reader", error));
    }
}


function convertTo24Hour(time) {
    const [hour, minute] = time.slice(0, -2).trim().split(":");
    const period = time.slice(-2).toUpperCase();
    const hour24 = Number(hour) % 12 + (period === "PM" ? 12 : 0);
    return `${String(hour24).padStart(2, "0")}:${minute}`;
}

function getUTCDate(year, month, day) {
    const date = new Date(Date.UTC(year, month, day));
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month || date.getUTCDate() !== day) {
        return null;
    }
    return date;
}

function shiftFromMatch(date, { startTime, endTime }) {
    return {
        date: date.toISOString().split("T")[0],
        startTime: convertTo24Hour(startTime),
        endTime: convertTo24Hour(endTime)
    };
}

function parseWeeklySchedule(text) {
    const weekStart = text.match(/\b(?<month>\d{1,2})\/(?<day>\d{1,2})\/(?<year>\d{4})\b/);
    if (!weekStart) {
        return [];
    }

    const { month, day, year } = weekStart.groups;
    const startDate = getUTCDate(Number(year), Number(month) - 1, Number(day));
    if (!startDate) {
        return [];
    }

    const shiftPattern = new RegExp(String.raw`\b(?<weekday>Mon|Tue|Wed|Thu|Fri|Sat|Sun)[^\n]*?${timeRangePattern}`, "gi");
    const shifts = [];
    for (const match of text.matchAll(shiftPattern)) {
        const shiftDate = new Date(startDate);
        shiftDate.setUTCDate(shiftDate.getUTCDate() + weekdays.indexOf(match.groups.weekday.toLowerCase()));
        shifts.push(shiftFromMatch(shiftDate, match.groups));
    }
    return shifts;
}

function parseCalendarSchedule(text) {
    const heading = text.match(/^[ \t]*(?<month>[a-z]{3,9})\.?[ \t]+(?<year>\d{4})[ \t]*\r?$/im);
    if (!heading) {
        return [];
    }

    const headingMonth = months.indexOf(heading.groups.month.slice(0, 3).toLowerCase());
    if (headingMonth === -1) {
        return [];
    }

    const headingYear = Number(heading.groups.year);
    const datePattern = /^[ \t]*(?:Mon(?:day)?|Tue(?:sday)?|Wed(?:nesday)?|Thu(?:rsday)?|Fri(?:day)?|Sat(?:urday)?|Sun(?:day)?)[, \t]+(?<month>[a-z]{3,9})[., \t]+(?<day>\d{1,2})\b/i;
    const timePattern = new RegExp(timeRangePattern, "i");
    const approvalNote = /awaiting\s+manager|not\s+responsible\s+for|this\s+shift\s+until/i;
    const shifts = [];
    let date = null;
    let awaitingApproval = false;

    for (const line of text.split(/\r?\n/)) {
        const dateMatch = line.match(datePattern);
        if (dateMatch) {
            const { month, day } = dateMatch.groups;
            const monthIndex = months.indexOf(month.slice(0, 3).toLowerCase());
            let year = headingYear;
            if (headingMonth === 11 && monthIndex === 0) {
                year += 1;
            } else if (headingMonth === 0 && monthIndex === 11) {
                year -= 1;
            }
            date = monthIndex === -1 ? null : getUTCDate(year, monthIndex, Number(day));
            awaitingApproval = false;
            continue;
        }
        if (!date) {
            continue;
        }

        awaitingApproval ||= approvalNote.test(line);
        const timeMatch = line.match(timePattern);
        if (timeMatch) {
            if (!awaitingApproval) {
                shifts.push(shiftFromMatch(date, timeMatch.groups));
            }
            awaitingApproval = false;
        }
    }
    return shifts;
}

function parseImageText(text) {
    const calendarShifts = parseCalendarSchedule(text);
    const shifts = calendarShifts.length > 0 ? calendarShifts : parseWeeklySchedule(text);
    return shifts.sort((a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime));
}

// Shift Values | Convert Node List to Array, then into K-V pairs
function getShiftData(rows = shiftFields.querySelectorAll(".shiftRow")) {
    return Array.from(rows, row => ({
        date: row.querySelector("input[name='day']").value,
        startTime: row.querySelector("input[name='startTime']").value,
        endTime: row.querySelector("input[name='endTime']").value
    }));
}

function isEmptyShiftRow(row) {
    return Array.from(row.querySelectorAll("input")).every(input => !input.value && !input.validity.badInput);
}

function isDuplicate(shift1, shift2) {
    return (
        shift1.date === shift2.date &&
        shift1.startTime === shift2.startTime &&
        shift1.endTime === shift2.endTime
    );
}

function findDuplicateShift(shifts, rows = shiftFields.querySelectorAll(".shiftRow")) {
    shiftFields.querySelectorAll(".duplicateShift").forEach(row => row.classList.remove("duplicateShift"));

    for (let i = 0; i < shifts.length; i++) {
        const shift = shifts[i];
        if (!shift.date || !shift.startTime || !shift.endTime) {
            continue;
        }
        for (let j = i + 1; j < shifts.length; j++) {
            if (isDuplicate(shift, shifts[j])) {
                rows[i].classList.add("duplicateShift");
                rows[j].classList.add("duplicateShift");
                return shifts[j];
            }
        }
    }

    return null;
}


function createShiftRow() {
    // <div> and <input> elements
    const shiftDiv = document.createElement("div");
    const dateInput = document.createElement("input");
    const startTime = document.createElement("input");
    const endTime = document.createElement("input");

    // Labels
    const dateLabel = document.createElement("label");
    const startLabel = document.createElement("label");
    const endLabel = document.createElement("label");
    dateLabel.textContent = "Shift Date";
    startLabel.textContent = "Start Time";
    endLabel.textContent = "End Time";

    // Date
    dateInput.setAttribute("type", "date");
    dateInput.setAttribute("name", "day");
    dateInput.setAttribute("required", "");
    dateInput.setAttribute("id", "date");
    validateNotInPast(dateInput);


    // Start Time
    startTime.setAttribute("type", "time");
    startTime.setAttribute("name", "startTime");
    startTime.setAttribute("required", "");
    startTime.setAttribute("step", "900");

    // End Time
    endTime.setAttribute("type", "time");
    endTime.setAttribute("name", "endTime");
    endTime.setAttribute("required", "");
    endTime.setAttribute("step", "900");

    shiftDiv.setAttribute("class", "shiftRow");

    /*
     * <div class="shiftRow">
     *      <label>
     *          Shift Date
     *          <input type="date">
     *      </label>
    */
    dateLabel.appendChild(dateInput);
    startLabel.appendChild(startTime);
    endLabel.appendChild(endTime);

    shiftDiv.appendChild(dateLabel);
    shiftDiv.appendChild(startLabel);
    shiftDiv.appendChild(endLabel);

    const removeButton = document.createElement("button");
    removeButton.type = "button";
    removeButton.className = "removeShift";
    removeButton.textContent = "Remove Shift";
    removeButton.addEventListener("click", () => removeShift(shiftDiv));
    shiftDiv.appendChild(removeButton);

    shiftFields.appendChild(shiftDiv);

    addShiftButton.scrollIntoView();

     // Used for populateShiftRows or it will return undefined
    return shiftDiv;

}

function populateShiftRows(shifts) {
    const rows = shiftFields.querySelectorAll(".shiftRow");
    const emptyRows = Array.from(rows).filter(isEmptyShiftRow);
    const existingShifts = getShiftData(rows);
    let addedShifts = 0;


    for (const shift of shifts) {
        if (existingShifts.some(existingShift => isDuplicate(existingShift, shift))) {
            continue;
        }

        const row = emptyRows.shift() ?? createShiftRow();
        row.querySelector("input[name='day']").value = shift.date;
        row.querySelector("input[name='startTime']").value = shift.startTime;
        row.querySelector("input[name='endTime']").value = shift.endTime;
        existingShifts.push(shift);
        addedShifts++;
    }
    return addedShifts;



}

function removeShift(row) {
    const adjacentRow = row.nextElementSibling ?? row.previousElementSibling;
    row.remove();
    log.textContent = "";
    findDuplicateShift(getShiftData());

    const nextButton = adjacentRow?.querySelector(".removeShift") ?? addShiftButton;
    nextButton.focus();
}

function clearAll() {
    if (activeImageImport) {
        finishImageImport(activeImageImport);
    }

    form.reset();
    shiftFields.replaceChildren();
    photoStatus.textContent = "";
    log.textContent = "";
    addShiftButton.focus();
}

function validateNotInPast(dateInput) {

    const now = new Date();

    const year = String(now.getFullYear());
    const month = String(now.getMonth() + 1).padStart(2, "0");
    const day = String(now.getDate()).padStart(2, "0");

    const today = `${year}-${month}-${day}`;

    dateInput.setAttribute("min", today);

}

function showLayoutDebug() {
    const row = document.querySelector(".shiftRow");
    const labels = [...document.querySelectorAll(".shiftRow > label")];

    const rowRect = row.getBoundingClientRect();
    const rowCenter = (rowRect.left + rowRect.right) / 2;

    let output = `
Viewport: ${window.innerWidth}

ROW
left: ${rowRect.left.toFixed(1)}
right: ${rowRect.right.toFixed(1)}
width: ${rowRect.width.toFixed(1)}
center: ${rowCenter.toFixed(1)}
`;

    labels.forEach((label, i) => {
        const input = label.querySelector("input");

        const labelRect = label.getBoundingClientRect();
        const inputRect = input.getBoundingClientRect();

        const style = getComputedStyle(input);

        output += `

FIELD ${i + 1}

Label:
left: ${labelRect.left.toFixed(1)}
right: ${labelRect.right.toFixed(1)}
width: ${labelRect.width.toFixed(1)}
center: ${((labelRect.left + labelRect.right) / 2).toFixed(1)}

Input:
left: ${inputRect.left.toFixed(1)}
right: ${inputRect.right.toFixed(1)}
width: ${inputRect.width.toFixed(1)}
center: ${((inputRect.left + inputRect.right) / 2).toFixed(1)}

CSS:
box-sizing: ${style.boxSizing}
computed width: ${style.width}
padding-left: ${style.paddingLeft}
padding-right: ${style.paddingRight}
border-left: ${style.borderLeftWidth}
border-right: ${style.borderRightWidth}
margin-left: ${style.marginLeft}
margin-right: ${style.marginRight}
`;
    });

    const oldDebug = document.getElementById("layoutDebug");

    if (oldDebug) {
        oldDebug.remove();
    }

    const debug = document.createElement("pre");
    debug.setAttribute("id", "layoutDebug");
    debug.textContent = output;

    document.body.appendChild(debug);
}


function formSubmission(event) {
    event.preventDefault();

    if (activeImageImport) {
        log.textContent = "Wait for the photo import to finish.";
        return;
    }

    const rows = Array.from(shiftFields.querySelectorAll(".shiftRow")).filter(row => !isEmptyShiftRow(row));
    if (rows.length === 0) {
        log.textContent = "Add at least one shift.";
        shiftFields.querySelector("input[name='day']").focus();
        return;
    }

    for (const row of rows) {
        const invalidField = row.querySelector("input:invalid");
        if (invalidField) {
            log.textContent = invalidField.validationMessage;
            invalidField.reportValidity();
            return;
        }
    }

    const shifts = getShiftData(rows);
    if (findDuplicateShift(shifts, rows)) {
        log.textContent = "Remove the duplicate shift and submit again.";
        return;
    }

    try {
        downloadICS(createICS(shifts));
        log.textContent = "Calendar file ready.";
    } catch (error) {
        log.textContent = "Could not download the calendar file. Try again.";
        console.error("Could not download the calendar file", error);
    }
}


function formatLocalICSDate(date, time) {
    const formattedDate = date.replaceAll("-", "");
    const formattedTime = time.replace(":", "");

    return `${formattedDate}T${formattedTime}00`;


}

function formatUTCICSDate(date) {


    return date
        .toISOString()
        .replaceAll("-", "")
        .replaceAll(":", "")
        .replace(/\.\d{3}Z$/, "Z");
}

function createICS(shifts) {

    const proId = "-//SovereignOrder//CalGeneration//EN"

    const dtStamp = formatUTCICSDate(new Date());

    const lines = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        `PRODID:${proId}`
    ];

    shifts.forEach(shift => {
        const uid = crypto.randomUUID() + "@github.com/SovereignOrder";

        const start = formatLocalICSDate(
            shift.date,
            shift.startTime
        );

        let endDate = shift.date;

        // Treat end time before start time as overnight shift
        if (shift.endTime <= shift.startTime) {
            const date = new Date(shift.date);

            date.setUTCDate(date.getUTCDate() + 1);

            endDate = date.toISOString().split("T")[0];
        }

        const end = formatLocalICSDate(
            endDate,
            shift.endTime
        );

        lines.push(
            "BEGIN:VEVENT",
            `UID:${uid}`,
            `DTSTAMP:${dtStamp}`,
            `DTSTART:${start}`,
            `DTEND:${end}`,
            `SUMMARY:${eventTitle.value.trim() || "Work"}`,
            "END:VEVENT",
        );

    });

    lines.push("END:VCALENDAR");



    return lines.join("\r\n");
}

function downloadICS(icsContent) {
    const calendarFile = new Blob(
        [icsContent],
        {
            type: "text/calendar;charset=utf-8"
        });

    const calendarFileURL = URL.createObjectURL(calendarFile);

    const downloadLink = document.createElement("a");
    downloadLink.setAttribute("href", calendarFileURL);
    downloadLink.setAttribute("download", "shiftsync-schedule.ics");

    document.body.appendChild(downloadLink);

    downloadLink.click();
    downloadLink.remove();

    URL.revokeObjectURL(calendarFileURL);

    // Let the browser start the download before it releases the file URL.
    setTimeout(() => URL.revokeObjectURL(calendarFileURL), 1000);



}
// When the user corrects their duplicate, it removes the red border
// Event Propagation 
shiftFields.addEventListener("change", () => {
    const duplicateRows = document.querySelectorAll(".duplicateShift");
    const shifts = getShiftData();

    duplicateRows.forEach(row => {
        row.classList.remove("duplicateShift");
    })

    findDuplicateShift(shifts);



})

clearImageButton.addEventListener("click", () => {
    scheduleImage.value = "";
});

document.addEventListener("DOMContentLoaded", () => {
    createShiftRow();

    form.noValidate = true;
    log.setAttribute("role", "status");

    scheduleImage.addEventListener("click", () => {
        // Clear the previous selection so the same photo can trigger another change.
        scheduleImage.value = "";
    });
    scheduleImage.addEventListener("change", queueScheduleImages);
    clearImageButton.addEventListener("click", () => {
        scheduleImage.value = "";
        if (activeImageImport) {
            finishImageImport(activeImageImport);
            photoStatus.textContent = "Photo import canceled.";
        } else {
            photoStatus.textContent = "";
        }
    });

    addShiftButton.addEventListener("click", () => {
        createShiftRow();
        addShiftButton.scrollIntoView();
    });

    clearAllButton.addEventListener("click", clearAll);

    shiftFields.addEventListener("change", () => {
        log.textContent = "";
        findDuplicateShift(getShiftData());
    });

    form.addEventListener("submit", formSubmission);
});