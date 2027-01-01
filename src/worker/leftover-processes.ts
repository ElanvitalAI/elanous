/** LEFTOVER-IS-NOT-WORK (12-29). S: tests that were cut off leave processes, up to 110 hours old, with their folder in a work tree. C: whoever asks
 *  «does something still work here» got a yes for good: four spots told to leave stayed 12 hours, and two finished batches were not collected.
 *  Q: which process is only left over? A: one that hangs under no ssh login and whose whole family has started nothing for `old` seconds. A body
 *  at work starts tools all the time, so its family is young. A process whose parents cannot be followed to the first process is work.
 *  Observe = `leftover-not-work` of the retire check · judge = this list · recover = the work of the folder is still taken before a machine ends.
 *
 *  awk program: rows «pid ppid seconds name» in, one leftover pid a line out. old <= 0 names none. */
export const LEFTOVER_AWK = String.raw`{p[$1]=$2;e[$1]=$3;c[$1]=$4} END{if(old<=0)exit;for(i in p){q=i;n=0;s=0;while(n++<40){if(c[q]~/^sshd/)s=1;if(!(p[q]>1)||!(p[q] in p))break;q=p[q]}
  if(s||p[q]!=1)continue;r[i]=q;if(!(q in y)||e[i]<y[q])y[q]=e[i]} for(i in r)if(y[r[i]]>=old)print i}`;
